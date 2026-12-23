import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, IndexNames, queryAll, TableNames } from './dynamo.js'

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

// DynamoDB has no batch update, so this is one UpdateItem per other participant.
export async function markUnreadForOthers(conversationId: string, exceptUserId: string): Promise<void> {
  const participants = await getParticipantsForConversation(conversationId)
  await Promise.all(
    participants
      .filter((p) => p.userId !== exceptUserId)
      .map((p) =>
        ddb.send(
          new UpdateCommand({
            TableName: TableNames.participants,
            Key: { conversationId, userId: p.userId },
            UpdateExpression: 'SET seen = :seen',
            ExpressionAttributeValues: { ':seen': false },
          })
        )
      )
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
