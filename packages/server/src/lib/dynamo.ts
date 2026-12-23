import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  QueryCommand,
  QueryCommandInput,
  ScanCommand,
  ScanCommandInput,
} from '@aws-sdk/lib-dynamodb'

const client = new DynamoDBClient({})

// Strip undefined attributes instead of throwing.
export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
})

export const TableNames = {
  users: process.env.USERS_TABLE!,
  usersByEmail: process.env.USERS_BY_EMAIL_TABLE!,
  usersByUsername: process.env.USERS_BY_USERNAME_TABLE!,
  participants: process.env.PARTICIPANTS_TABLE!,
  messages: process.env.MESSAGES_TABLE!,
  connections: process.env.CONNECTIONS_TABLE!,
  connectionUsers: process.env.CONNECTION_USERS_TABLE!,
  userConnections: process.env.USER_CONNECTIONS_TABLE!,
  conversations: process.env.CONVERSATIONS_TABLE!,
  conversationsByKey: process.env.CONVERSATIONS_BY_KEY_TABLE!,
}

export const IndexNames = {
  // GSI on ParticipantsTable (userId, conversationId): the reverse of the table key.
  participantsByUser: 'ByUserIndex',
  // GSI on ParticipantsTable (userId, lastActivityAt): a user's conversations,
  // newest activity first. Only rows with a message are in it.
  participantsByActivity: 'ByActivityIndex',
  // GSI on UsersTable (listKey, usernameLower): every user, alphabetically.
  usersByUsername: 'ByUsernameIndex',
}

// A single Query or Scan returns at most 1 MB, then hands back a key to
// continue from. These follow it, so a large result isn't silently cut short.
export async function queryAll(input: QueryCommandInput): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let startKey: Record<string, unknown> | undefined
  do {
    const page = await ddb.send(new QueryCommand({ ...input, ExclusiveStartKey: startKey }))
    items.push(...(page.Items ?? []))
    startKey = page.LastEvaluatedKey
  } while (startKey)
  return items
}

export async function scanAll(input: ScanCommandInput): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let startKey: Record<string, unknown> | undefined
  do {
    const page = await ddb.send(new ScanCommand({ ...input, ExclusiveStartKey: startKey }))
    items.push(...(page.Items ?? []))
    startKey = page.LastEvaluatedKey
  } while (startKey)
  return items
}

const BATCH_GET_MAX_KEYS = 100
const BATCH_GET_MAX_ATTEMPTS = 5

// BatchGet takes at most 100 keys and may return some as `UnprocessedKeys`
// when throttled, so chunk the keys and retry what comes back.
export async function batchGetAll(
  tableName: string,
  keys: Record<string, unknown>[]
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  for (let i = 0; i < keys.length; i += BATCH_GET_MAX_KEYS) {
    let pending: Record<string, unknown>[] = keys.slice(i, i + BATCH_GET_MAX_KEYS)
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt === BATCH_GET_MAX_ATTEMPTS) throw new Error(`BatchGet on ${tableName} left keys unprocessed`)
      const result = await ddb.send(new BatchGetCommand({ RequestItems: { [tableName]: { Keys: pending } } }))
      items.push(...(result.Responses?.[tableName] ?? []))
      pending = result.UnprocessedKeys?.[tableName]?.Keys ?? []
    }
  }
  return items
}

// Runs `fn` over `items` with at most `limit` in flight, so a large fan-out
// doesn't hit AWS rate limits all at once. Resolves when all are done.
export async function forEachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) await fn(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}
