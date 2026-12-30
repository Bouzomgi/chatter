import { randomUUID } from 'crypto'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { encodeCursor } from './cursor.js'
import { batchGetAll, ddb, IndexNames, TableNames } from './dynamo.js'
import { transactWrite } from './transact.js'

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
export class SignupsClosedError extends Error {}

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
  const day = Math.floor(Date.now() / 86_400_000)
  const user: User = {
    userId: randomUUID(),
    username: input.username,
    email: input.email,
    passwordHash: input.passwordHash,
    avatarIndex: input.avatarIndex,
    createdAt: new Date().toISOString(),
  }

  try {
    await transactWrite({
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
        // How many accounts may be created in a day, by everyone together. Last,
        // which is where its failure is looked for below.
        {
          Update: {
            TableName: TableNames.signupCounts,
            Key: { day: String(day) },
            UpdateExpression: 'ADD signups :one SET expiresAt = :expiresAt',
            ConditionExpression: 'attribute_not_exists(signups) OR signups < :max',
            ExpressionAttributeValues: {
              ':one': 1,
              ':max': Number(process.env.SIGNUPS_PER_DAY),
              ':expiresAt': (day + 2) * 86_400,
            },
          },
        },
      ],
    })
  } catch (err) {
    if (err instanceof TransactionCanceledException) {
      if (err.CancellationReasons?.[3]?.Code === 'ConditionalCheckFailed') {
        throw new SignupsClosedError('too many signups today')
      }
      // The email and username items. Any other cancellation isn't the user's doing.
      if (err.CancellationReasons?.slice(0, 2).some((r) => r.Code === 'ConditionalCheckFailed')) {
        throw new UsernameOrEmailTakenError('username or email taken')
      }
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
export interface UserPage {
  users: UserSummary[]
  nextCursor: string | null
}

// Everyone but `userId`, alphabetically (case-insensitive), a page at a time.
// The caller is dropped by a filter, which DynamoDB applies after reading the
// page, so a page can come back one short; `nextCursor` is what says there's more.
export async function listUsersPage(
  userId: string,
  limit: number,
  startKey?: Record<string, string>
): Promise<UserPage> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TableNames.users,
      IndexName: IndexNames.usersByUsername,
      KeyConditionExpression: 'listKey = :listKey',
      FilterExpression: 'userId <> :userId',
      ExpressionAttributeValues: { ':listKey': USER_LIST_KEY, ':userId': userId },
      Limit: limit,
      ExclusiveStartKey: startKey,
    })
  )
  const users = (result.Items ?? []).map((item) => ({
    id: item.userId as string,
    username: item.username as string,
    avatarIndex: item.avatarIndex as number,
  }))
  return { users, nextCursor: encodeCursor(result.LastEvaluatedKey) }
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
