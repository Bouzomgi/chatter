import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { encodeCursor } from './cursor.js'
import { ddb, IndexNames, queryAll, TableNames } from './dynamo.js'
import type { MessageWithCursor } from './messages.js'

interface Participant {
  conversationId: string
  userId: string
  seen: boolean
}

export async function isParticipant(conversationId: string, userId: string): Promise<boolean> {
  // Consistent: a conversation is often written to just after it's created.
  const result = await ddb.send(
    new GetCommand({ TableName: TableNames.participants, Key: { conversationId, userId }, ConsistentRead: true })
  )
  return result.Item !== undefined
}

// Queries the ByUserIndex GSI, the reverse of the table key.
export async function getConversationIdsForUser(userId: string): Promise<string[]> {
  const items = await queryAll({
    TableName: TableNames.participants,
    IndexName: IndexNames.participantsByUser,
    KeyConditionExpression: 'userId = :userId',
    ExpressionAttributeValues: { ':userId': userId },
    ProjectionExpression: 'conversationId',
  })
  return items.map((item) => item.conversationId as string)
}

// Anyone can add a user to a conversation, and connecting and disconnecting do
// work for each one, so there's a ceiling on how many get live messages.
export const MAX_LIVE_CONVERSATIONS = 500

/** The conversations a socket joins: all of them, or past the ceiling the most recently active. */
export async function getLiveConversationIds(userId: string): Promise<string[]> {
  const all = await getConversationIdsForUser(userId)
  if (all.length <= MAX_LIVE_CONVERSATIONS) return all

  const recent: string[] = []
  let startKey: Record<string, unknown> | undefined
  do {
    const page = await ddb.send(
      new QueryCommand({
        TableName: TableNames.participants,
        IndexName: IndexNames.participantsByActivity,
        KeyConditionExpression: 'userId = :userId',
        ExpressionAttributeValues: { ':userId': userId },
        ProjectionExpression: 'conversationId',
        ScanIndexForward: false,
        Limit: MAX_LIVE_CONVERSATIONS - recent.length,
        ExclusiveStartKey: startKey,
      })
    )
    recent.push(...(page.Items ?? []).map((item) => item.conversationId as string))
    startKey = page.LastEvaluatedKey
  } while (startKey && recent.length < MAX_LIVE_CONVERSATIONS)
  return recent
}

// One page of a user's conversations, newest activity first, from the
// ByActivityIndex. The rows carry the latest message and creation time, so the
// list needs nothing else per conversation. A conversation with no messages has
// no row in the index, which is what keeps it out of the list.
export interface ActivityRow {
  conversationId: string
  seen: boolean
  conversationCreatedAt?: string
  lastActivityAt: string
  latestMessage: MessageWithCursor
}

export async function listActivityPage(
  userId: string,
  limit: number,
  startKey?: Record<string, string>
): Promise<{ rows: ActivityRow[]; nextCursor: string | null }> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TableNames.participants,
      IndexName: IndexNames.participantsByActivity,
      KeyConditionExpression: 'userId = :userId',
      ExpressionAttributeValues: { ':userId': userId },
      ScanIndexForward: false,
      Limit: limit,
      ExclusiveStartKey: startKey,
    })
  )
  return { rows: (result.Items ?? []) as ActivityRow[], nextCursor: encodeCursor(result.LastEvaluatedKey) }
}

export async function getParticipantsForConversation(conversationId: string): Promise<Participant[]> {
  const items = await queryAll({
    TableName: TableNames.participants,
    KeyConditionExpression: 'conversationId = :conversationId',
    ExpressionAttributeValues: { ':conversationId': conversationId },
    // A first message can follow the conversation's creation within
    // milliseconds, and a participant missed here never gets it in their list.
    ConsistentRead: true,
  })
  return items as unknown as Participant[]
}

// The list shows one line of the latest message. The rows, and the index that
// copies them, are written for every participant of every message, so keeping
// the whole body would make a send's cost grow with its length and group size.
const PREVIEW_LENGTH = 200

export function toPreview(message: MessageWithCursor): MessageWithCursor {
  // By code point, so an emoji isn't cut in half.
  return { ...message, body: Array.from(message.body).slice(0, PREVIEW_LENGTH).join('') }
}

// After a message is sent, every participant's row gets a preview of it and the
// time (what the conversation list is sorted and rendered from), and everyone
// but the sender is marked unread. DynamoDB has no batch update, so this is one
// UpdateItem per participant.
//
// Two sends can race, so a row only takes a message that isn't older than the
// one it already holds; an older one losing is fine.
export async function recordMessage(message: MessageWithCursor): Promise<void> {
  const participants = await getParticipantsForConversation(message.conversationId)
  const preview = toPreview(message)
  await Promise.all(
    participants.map(async (p) => {
      const isSender = p.userId === message.senderId
      try {
        await ddb.send(
          new UpdateCommand({
            TableName: TableNames.participants,
            Key: { conversationId: message.conversationId, userId: p.userId },
            UpdateExpression: `SET lastActivityAt = :at, latestMessage = :message${isSender ? '' : ', seen = :seen'}`,
            ConditionExpression: 'attribute_not_exists(lastActivityAt) OR lastActivityAt <= :at',
            ExpressionAttributeValues: {
              ':at': message.createdAt,
              ':message': preview,
              ...(isSender ? {} : { ':seen': false }),
            },
          })
        )
      } catch (err) {
        if (!(err instanceof ConditionalCheckFailedException)) throw err
      }
    })
  )
}

export async function markRead(conversationId: string, userId: string): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: TableNames.participants,
      Key: { conversationId, userId },
      UpdateExpression: 'SET seen = :seen',
      ExpressionAttributeValues: { ':seen': true },
    })
  )
}
