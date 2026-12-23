import { randomUUID } from 'crypto'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { batchGetAll, ddb, scanAll, TableNames } from './dynamo.js'

export interface User {
  userId: string
  username: string
  email: string
  passwordHash: string
  avatarIndex: number
  createdAt: string
}

// The wire shape (@chatter/shared's User): `id`, not the stored key name `userId`.
interface PublicUser {
  id: string
  username: string
  email: string
  avatarIndex: number
  createdAt: string
}

export function toPublicUser(user: User): PublicUser {
  const { userId, username, email, avatarIndex, createdAt } = user
  return { id: userId, username, email, avatarIndex, createdAt }
}

// Every user row carries this and a lowercase copy of the username: the keys
// of the ByUsernameIndex that lists users alphabetically.
export const USER_LIST_KEY = 'USERS'

export class UsernameOrEmailTakenError extends Error {}

// DynamoDB has no unique constraints beyond primary keys, so uniqueness is
// enforced by two reverse-lookup tables written in one transaction. The
// username key is lowercase so `Bob` and `bob` collide; the record keeps the
// chosen casing. Usernames registered before this are keyed as typed, so they
// only block the exact same string.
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
              Item: { ...user, listKey: USER_LIST_KEY, usernameLower: user.username.toLowerCase() },
            },
          },
        ],
      })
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

// Usernames are unique case-insensitively, so the lookup table is keyed lowercase.
export async function getUserByUsername(username: string): Promise<User | null> {
  const lookup = await ddb.send(
    new GetCommand({ TableName: TableNames.usersByUsername, Key: { username: username.toLowerCase() } })
  )
  const userId = (lookup.Item as { userId: string } | undefined)?.userId
  return userId ? getUserById(userId) : null
}

export async function getUsersByIds(userIds: string[]): Promise<User[]> {
  if (userIds.length === 0) return []
  const items = await batchGetAll(
    TableNames.users,
    userIds.map((userId) => ({ userId }))
  )
  return items as unknown as User[]
}

export interface UserSummary {
  id: string
  username: string
  avatarIndex: number
}

// A full table scan: fine at this app's scale, but needs a different design
// for a large user base (see #69). Narrower than PublicUser on purpose: any
// authenticated user can see this list, so it leaves out the email.
export async function listUsersExcept(userId: string): Promise<UserSummary[]> {
  const items = await scanAll({ TableName: TableNames.users })
  const users = (items as unknown as User[])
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
    })
  )
  return result.Attributes as User
}
