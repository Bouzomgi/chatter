import { randomUUID } from 'crypto'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { BatchGetCommand, GetCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

export interface User {
  userId: string
  username: string
  email: string
  passwordHash: string
  avatarIndex: number
  createdAt: string
}

// The wire shape the client (and @chatter/shared's User type) expects: `id`,
// not `userId`. Storage keeps `userId` as its key name — that's an internal
// DynamoDB decision, not the API contract — so every response that includes
// a user goes through this rename at the boundary.
export interface PublicUser {
  id: string
  username: string
  email: string
  avatarIndex: number
  createdAt: string
}

export function toPublicUser(user: User): PublicUser {
  const { userId, passwordHash: _passwordHash, ...rest } = user
  return { id: userId, ...rest }
}

export class UsernameOrEmailTakenError extends Error {}

// Users are stored three ways: the canonical record (keyed by userId), and
// two reverse-lookup tables (keyed by email / username) that exist purely to
// give DynamoDB something to enforce uniqueness against — it has no native
// unique-constraint concept outside of primary keys. The transaction fails
// atomically if either the email or username is already taken. The username
// lookup is keyed lowercase so `Bob` and `bob` collide; the record keeps the
// casing the person chose for display. Usernames registered before this are
// keyed as typed, so they only block the exact same string.
export async function createUser(input: {
  username: string
  email: string
  passwordHash: string
  avatarIndex: number
}): Promise<User> {
  const user: User = {
    userId: randomUUID(),
    username: input.username,
    email: input.email,
    passwordHash: input.passwordHash,
    avatarIndex: input.avatarIndex,
    createdAt: new Date().toISOString(),
  }

  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TableNames.usersByEmail,
              Item: { email: user.email, userId: user.userId },
              ConditionExpression: 'attribute_not_exists(email)',
            },
          },
          {
            Put: {
              TableName: TableNames.usersByUsername,
              Item: { username: user.username.toLowerCase(), userId: user.userId },
              ConditionExpression: 'attribute_not_exists(username)',
            },
          },
          {
            Put: {
              TableName: TableNames.users,
              Item: user,
            },
          },
        ],
      }),
    )
  } catch (err) {
    if (err instanceof TransactionCanceledException) {
      throw new UsernameOrEmailTakenError('username or email taken')
    }
    throw err
  }

  return user
}

export async function getUserById(userId: string): Promise<User | null> {
  const result = await ddb.send(new GetCommand({ TableName: TableNames.users, Key: { userId } }))
  return (result.Item as User | undefined) ?? null
}

async function userIdForEmail(email: string): Promise<string | undefined> {
  const lookup = await ddb.send(new GetCommand({ TableName: TableNames.usersByEmail, Key: { email } }))
  return (lookup.Item as { userId: string } | undefined)?.userId
}

// `email` must already be normalized. Accounts registered before emails were
// normalized may be stored with their original casing, so a miss on the
// normalized form falls back to `legacyEmail` (what the person typed, trimmed)
// — those accounts keep working. New accounts are always stored normalized.
export async function getUserByEmail(email: string, legacyEmail?: string): Promise<User | null> {
  let userId = await userIdForEmail(email)
  if (!userId && legacyEmail && legacyEmail !== email) userId = await userIdForEmail(legacyEmail)
  if (!userId) return null
  return getUserById(userId)
}

// Usernames are unique case-insensitively, so the lookup table is keyed lowercase.
export async function getUserByUsername(username: string): Promise<User | null> {
  const lookup = await ddb.send(
    new GetCommand({ TableName: TableNames.usersByUsername, Key: { username: username.toLowerCase() } }),
  )
  const userId = (lookup.Item as { userId: string } | undefined)?.userId
  return userId ? getUserById(userId) : null
}

export async function getUsersByIds(userIds: string[]): Promise<User[]> {
  if (userIds.length === 0) return []
  const result = await ddb.send(
    new BatchGetCommand({
      RequestItems: { [TableNames.users]: { Keys: userIds.map((userId) => ({ userId })) } },
    }),
  )
  return (result.Responses?.[TableNames.users] as User[] | undefined) ?? []
}

export interface UserSummary {
  id: string
  username: string
  avatarIndex: number
}

// No index makes "every user but me" cheap in DynamoDB the way it was with a
// single indexed SQL query — this is a full table scan. Fine at this app's
// scale (a personal contact list); would need a different design well before
// it wasn't. Deliberately narrower than PublicUser — this list is visible to
// any authenticated user, so it excludes email the way the original route's
// `select` clause did.
export async function listUsersExcept(userId: string): Promise<UserSummary[]> {
  const result = await ddb.send(new ScanCommand({ TableName: TableNames.users }))
  const users = ((result.Items as User[] | undefined) ?? [])
    .filter((user) => user.userId !== userId)
    .map((user) => ({ id: user.userId, username: user.username, avatarIndex: user.avatarIndex }))
  users.sort((a, b) => a.username.localeCompare(b.username))
  return users
}

export async function updateAvatarIndex(userId: string, avatarIndex: number): Promise<User> {
  const result = await ddb.send(
    new UpdateCommand({
      TableName: TableNames.users,
      Key: { userId },
      UpdateExpression: 'SET avatarIndex = :avatarIndex',
      ExpressionAttributeValues: { ':avatarIndex': avatarIndex },
      ReturnValues: 'ALL_NEW',
    }),
  )
  return result.Attributes as User
}
