import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

// Far more than anyone types; it only stops scripts.
export const MESSAGES_PER_MINUTE = 60

/** Counts a message against the sender's current minute. False if they've used it up. */
export async function countMessage(userId: string): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000)
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TableNames.messageCounts,
        // A key per minute, so TTL deleting rows late doesn't matter.
        Key: { userMinute: `${userId}#${minute}` },
        UpdateExpression: 'ADD sent :one SET expiresAt = :expiresAt',
        ConditionExpression: 'attribute_not_exists(sent) OR sent < :max',
        ExpressionAttributeValues: { ':one': 1, ':max': MESSAGES_PER_MINUTE, ':expiresAt': (minute + 2) * 60 },
      })
    )
    return true
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false
    throw err
  }
}
