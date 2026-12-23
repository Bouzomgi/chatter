import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, IndexNames, queryAll, TableNames } from './dynamo.js'
import type { MessageWithCursor } from './messages.js'

interface Participant {
  conversationId: string
  userId: string
  seen: boolean
}

export async function isParticipant(conversationId: string, userId: string): Promise<boolean> {
  const result = await ddb.send(new GetCommand({ TableName: TableNames.participants, Key: { conversationId, userId } }))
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

export async function getParticipantsForConversation(conversationId: string): Promise<Participant[]> {
  const items = await queryAll({
    TableName: TableNames.participants,
    KeyConditionExpression: 'conversationId = :conversationId',
    ExpressionAttributeValues: { ':conversationId': conversationId },
  })
  return items as unknown as Participant[]
}

// After a message is sent, every participant's row gets a copy of it and the
// time (what the conversation list is sorted and rendered from), and everyone
// but the sender is marked unread. DynamoDB has no batch update, so this is one
// UpdateItem per participant.
//
// Two sends can race, so a row only takes a message that isn't older than the
// one it already holds; an older one losing is fine.
export async function recordMessage(message: MessageWithCursor): Promise<void> {
  const participants = await getParticipantsForConversation(message.conversationId)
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
              ':message': message,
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
