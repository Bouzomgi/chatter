import { randomUUID } from 'crypto'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'
import { transactWrite } from './transact.js'

export interface Conversation {
  conversationId: string
  createdAt: string
}

// Far more than anyone needs; it only stops scripts filling other people's lists.
export const NEW_CONVERSATIONS_PER_DAY = 50

// A stable key for the sorted participant set, for the uniqueness check.
function participantSetKey(participantIds: string[]): string {
  return [...participantIds].sort().join('#')
}

// `isNew` drives the route's 201 vs 200. Null if `creatorId` has created too many
// today; finding one that already exists is never limited.
export async function findOrCreateConversation(
  creatorId: string,
  participantIds: string[]
): Promise<{ conversation: Conversation; isNew: boolean } | null> {
  const key = participantSetKey(participantIds)
  const newConversation: Conversation = { conversationId: randomUUID(), createdAt: new Date().toISOString() }

  const day = Math.floor(Date.now() / 86_400_000)
  let overLimit = false

  try {
    await transactWrite({
      TransactItems: [
        // First, so that its failure can be told apart below. In the transaction,
        // so that only a conversation that gets created is counted.
        {
          Update: {
            TableName: TableNames.conversationCounts,
            Key: { userDay: `${creatorId}#${day}` },
            UpdateExpression: 'ADD created :one SET expiresAt = :expiresAt',
            ConditionExpression: 'attribute_not_exists(created) OR created < :max',
            ExpressionAttributeValues: {
              ':one': 1,
              ':max': NEW_CONVERSATIONS_PER_DAY,
              ':expiresAt': (day + 2) * 86_400,
            },
          },
        },
        {
          Put: {
            TableName: TableNames.conversationsByKey,
            Item: { participantSetKey: key, conversationId: newConversation.conversationId },
            ConditionExpression: 'attribute_not_exists(participantSetKey)',
          },
        },
        {
          Put: {
            TableName: TableNames.conversations,
            Item: newConversation,
          },
        },
        ...participantIds.map((userId) => ({
          Put: {
            TableName: TableNames.participants,
            Item: {
              conversationId: newConversation.conversationId,
              userId,
              seen: true,
              conversationCreatedAt: newConversation.createdAt,
            },
          },
        })),
      ],
    })
    return { conversation: newConversation, isNew: true }
  } catch (err) {
    if (!(err instanceof TransactionCanceledException)) throw err
    overLimit = err.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed'
  }

  // Someone (possibly this same request racing another) already created a
  // conversation with this exact participant set — look it up instead.
  const lookup = await ddb.send(
    // Consistent: the loser of two identical creates looks right after the winner.
    new GetCommand({ TableName: TableNames.conversationsByKey, Key: { participantSetKey: key }, ConsistentRead: true })
  )
  const conversationId = (lookup.Item as { conversationId: string } | undefined)?.conversationId
  if (!conversationId) {
    if (overLimit) return null
    // The transaction failed for some other reason (e.g. a participant Put
    // collided) — surface it rather than pretending we found a conversation.
    throw new Error('failed to create or locate conversation')
  }

  const existing = await getConversationById(conversationId)
  if (!existing) throw new Error('conversation record missing after lookup')
  return { conversation: existing, isNew: false }
}

export async function getConversationById(conversationId: string): Promise<Conversation | null> {
  const result = await ddb.send(
    new GetCommand({ TableName: TableNames.conversations, Key: { conversationId }, ConsistentRead: true })
  )
  return (result.Item as Conversation | undefined) ?? null
}
