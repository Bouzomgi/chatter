import {
  BatchWriteCommand,
  DeleteCommand,
  QueryCommand,
  ScanCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb'

// Removes the throwaway accounts the browser E2E tests leave on staging (see
// packages/e2e/browser/helpers.ts: `e2e-<label>-<id>` / `...@example.com`),
// along with their conversations and messages. Never run against prod: the
// CLI (bin/cleanup-e2e.ts) refuses anything but a non-prod stack.

export interface Tables {
  users: string
  usersByEmail: string
  usersByUsername: string
  participants: string
  conversations: string
  conversationsByKey: string
  messages: string
}

interface UserRow {
  userId: string
  username: string
  email: string
}

export interface CleanupResult {
  users: number
  conversations: number
  messages: number
  // E2E users left alone because a real (non-e2e) account shares a
  // conversation with them.
  skippedUsers: string[]
}

// Both must match, so a real account can't be caught by accident.
export function isE2eUser(user: { username?: string; email?: string }): boolean {
  return !!user.username?.startsWith('e2e-') && !!user.email?.startsWith('e2e-') && !!user.email?.endsWith('@example.com')
}

async function queryAll(
  ddb: DynamoDBDocumentClient,
  input: ConstructorParameters<typeof QueryCommand>[0],
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let key: Record<string, unknown> | undefined
  do {
    const page = await ddb.send(new QueryCommand({ ...input, ExclusiveStartKey: key }))
    items.push(...((page.Items as Record<string, unknown>[] | undefined) ?? []))
    key = page.LastEvaluatedKey
  } while (key)
  return items
}

async function findE2eUsers(ddb: DynamoDBDocumentClient, table: string): Promise<UserRow[]> {
  const found: UserRow[] = []
  let key: Record<string, unknown> | undefined
  do {
    const page = await ddb.send(
      new ScanCommand({
        TableName: table,
        FilterExpression: 'begins_with(username, :p)',
        ExpressionAttributeValues: { ':p': 'e2e-' },
        ExclusiveStartKey: key,
      }),
    )
    for (const item of (page.Items as UserRow[] | undefined) ?? []) if (isE2eUser(item)) found.push(item)
    key = page.LastEvaluatedKey
  } while (key)
  return found
}

async function batchDelete(ddb: DynamoDBDocumentClient, table: string, keys: Record<string, unknown>[]) {
  for (let i = 0; i < keys.length; i += 25) {
    let pending = keys.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } }))
    // BatchWrite can return unprocessed items under load; retry those.
    for (let attempt = 0; pending.length > 0 && attempt < 5; attempt++) {
      const res = await ddb.send(new BatchWriteCommand({ RequestItems: { [table]: pending } }))
      pending = (res.UnprocessedItems?.[table] as typeof pending | undefined) ?? []
    }
    if (pending.length > 0) throw new Error(`could not delete ${pending.length} items from ${table}`)
  }
}

export async function cleanupE2eUsers(
  ddb: DynamoDBDocumentClient,
  tables: Tables,
  { dryRun }: { dryRun: boolean },
): Promise<CleanupResult> {
  const candidates = await findE2eUsers(ddb, tables.users)
  const candidateIds = new Set(candidates.map((u) => u.userId))

  // conversationId -> every participant's userId
  const conversations = new Map<string, string[]>()
  for (const user of candidates) {
    const mine = await queryAll(ddb, {
      TableName: tables.participants,
      IndexName: 'ByUserIndex',
      KeyConditionExpression: 'userId = :u',
      ExpressionAttributeValues: { ':u': user.userId },
    })
    for (const row of mine) {
      const conversationId = row.conversationId as string
      if (conversations.has(conversationId)) continue
      const members = await queryAll(ddb, {
        TableName: tables.participants,
        KeyConditionExpression: 'conversationId = :c',
        ExpressionAttributeValues: { ':c': conversationId },
      })
      conversations.set(conversationId, members.map((m) => m.userId as string))
    }
  }

  // A real account that chatted with an e2e user keeps that conversation, and
  // so keeps every e2e user in it: deleting either half would leave the real
  // account's conversation list pointing at something missing. That spreads
  // (an e2e user kept this way may be in other conversations too), so repeat
  // until nothing new is kept.
  const keep = new Set<string>()
  for (let changed = true; changed; ) {
    changed = false
    for (const members of conversations.values()) {
      if (!members.some((id) => !candidateIds.has(id) || keep.has(id))) continue
      for (const id of members) {
        if (candidateIds.has(id) && !keep.has(id)) {
          keep.add(id)
          changed = true
        }
      }
    }
  }
  const users = candidates.filter((u) => !keep.has(u.userId))
  const doomed = [...conversations].filter(([, members]) => members.every((id) => !keep.has(id)))

  const result: CleanupResult = {
    users: users.length,
    conversations: doomed.length,
    messages: 0,
    skippedUsers: candidates.filter((u) => keep.has(u.userId)).map((u) => u.username),
  }

  for (const [conversationId, members] of doomed) {
    const messages = await queryAll(ddb, {
      TableName: tables.messages,
      KeyConditionExpression: 'conversationId = :c',
      ExpressionAttributeValues: { ':c': conversationId },
      ProjectionExpression: 'conversationId, sortKey',
    })
    result.messages += messages.length
    if (dryRun) continue

    await batchDelete(ddb, tables.messages, messages as Record<string, unknown>[])
    await batchDelete(
      ddb,
      tables.participants,
      members.map((userId) => ({ conversationId, userId })),
    )
    // Same key findOrCreateConversation() writes (src/lib/conversations.ts).
    await ddb.send(
      new DeleteCommand({
        TableName: tables.conversationsByKey,
        Key: { participantSetKey: [...members].sort().join('#') },
      }),
    )
    await ddb.send(new DeleteCommand({ TableName: tables.conversations, Key: { conversationId } }))
  }

  if (!dryRun) {
    for (const user of users) {
      await ddb.send(new DeleteCommand({ TableName: tables.usersByEmail, Key: { email: user.email } }))
      await ddb.send(new DeleteCommand({ TableName: tables.usersByUsername, Key: { username: user.username.toLowerCase() } }))
      await ddb.send(new DeleteCommand({ TableName: tables.users, Key: { userId: user.userId } }))
    }
  }

  return result
}
