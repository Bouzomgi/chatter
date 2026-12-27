import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

// After this many wrong passwords, a username is locked. The count is forgotten
// LOCK_SECONDS after the last counted attempt, which also ends a lock.
const MAX_ATTEMPTS = 10
export const LOCK_SECONDS = 15 * 60

/** Whether the write happened; false if its condition didn't hold. */
async function written(write: Promise<unknown>): Promise<boolean> {
  try {
    await write
    return true
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false
    throw err
  }
}

/**
 * Counts an attempt before the password is checked, so that parallel requests
 * can't all slip in under the limit. Returns false if the username is locked.
 * Usernames with no account are counted the same way, so a lock doesn't reveal
 * which ones exist.
 */
export async function recordLoginAttempt(username: string): Promise<boolean> {
  const key = username.toLowerCase()
  const now = Math.floor(Date.now() / 1000)
  const expiresAt = now + LOCK_SECONDS

  const increment = () =>
    written(
      ddb.send(
        new UpdateCommand({
          TableName: TableNames.loginAttempts,
          Key: { username: key },
          UpdateExpression: 'ADD attempts :one SET expiresAt = :expiresAt',
          ConditionExpression: 'expiresAt > :now AND attempts < :max',
          ExpressionAttributeValues: { ':one': 1, ':expiresAt': expiresAt, ':now': now, ':max': MAX_ATTEMPTS },
        })
      )
    )
  // TTL deletes expired rows late, so an expired one is overwritten here.
  const startOver = () =>
    written(
      ddb.send(
        new PutCommand({
          TableName: TableNames.loginAttempts,
          Item: { username: key, attempts: 1, expiresAt },
          ConditionExpression: 'attribute_not_exists(username) OR expiresAt <= :now',
          ExpressionAttributeValues: { ':now': now },
        })
      )
    )

  // The last increment covers another request creating the row in between.
  return (await increment()) || (await startOver()) || (await increment())
}

export async function clearLoginAttempts(username: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: TableNames.loginAttempts, Key: { username: username.toLowerCase() } }))
}
