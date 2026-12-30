import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

// Far more than anyone types; they only stop scripts. The daily one bounds what
// one account can write over time, which matters most in large groups.
export const MESSAGES_PER_MINUTE = 60
export const MESSAGES_PER_DAY = 2000

// Adds one to a counter row unless it has reached `max`. A key per period, so
// TTL deleting rows late doesn't matter.
async function count(key: string, max: number, expiresAt: number): Promise<boolean> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TableNames.messageCounts,
        Key: { userMinute: key },
        UpdateExpression: 'ADD sent :one SET expiresAt = :expiresAt',
        ConditionExpression: 'attribute_not_exists(sent) OR sent < :max',
        ExpressionAttributeValues: { ':one': 1, ':max': max, ':expiresAt': expiresAt },
      })
    )
    return true
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false
    throw err
  }
}

/** Counts a message against the sender's current minute and day (UTC). False if either is used up. */
export async function countMessage(userId: string): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000)
  const day = Math.floor(Date.now() / 86_400_000)
  return (
    (await count(`${userId}#${minute}`, MESSAGES_PER_MINUTE, (minute + 2) * 60)) &&
    (await count(`${userId}#day#${day}`, MESSAGES_PER_DAY, (day + 2) * 86_400))
  )
}
