import {
  GetCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { USER_LIST_KEY } from '../lib/users.js'
import { toPreview } from '../lib/participants.js'
import type { MessageWithCursor } from '../lib/messages.js'

// One-off: gives rows written before the pagination indexes existed the
// attributes those indexes are built from (an index only contains rows that
// have its key attributes).
//   - users: `listKey` and `usernameLower`, for ByUsernameIndex.
//   - participants: `conversationCreatedAt`, and for conversations that have
//     messages, `lastActivityAt` and `latestMessage`, for ByActivityIndex.
// Safe to re-run, and to run while the app is live: a row that already holds a
// newer message from the live code is never overwritten.

export interface Tables {
  users: string
  participants: string
  conversations: string
  messages: string
}

export interface BackfillResult {
  users: number
  participantRows: number
  // Of those, rows that now have a latest message (the rest are conversations with none yet).
  withMessages: number
}

async function scanAll(ddb: DynamoDBDocumentClient, table: string): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let key: Record<string, unknown> | undefined
  do {
    const page = await ddb.send(new ScanCommand({ TableName: table, ExclusiveStartKey: key }))
    items.push(...((page.Items as Record<string, unknown>[] | undefined) ?? []))
    key = page.LastEvaluatedKey
  } while (key)
  return items
}

// The same shape the app stores on a participant row (MessageWithCursor).
async function latestMessage(ddb: DynamoDBDocumentClient, table: string, conversationId: string) {
  const result = await ddb.send(
    new QueryCommand({
      TableName: table,
      KeyConditionExpression: 'conversationId = :conversationId',
      ExpressionAttributeValues: { ':conversationId': conversationId },
      ScanIndexForward: false,
      Limit: 1,
    })
  )
  const item = result.Items?.[0] as ({ sortKey: string } & Record<string, unknown>) | undefined
  if (!item) return null
  const { sortKey, ...message } = item
  return { ...toPreview({ ...message, cursor: sortKey } as MessageWithCursor) }
}

export async function backfillPagination(
  ddb: DynamoDBDocumentClient,
  tables: Tables,
  { dryRun }: { dryRun: boolean }
): Promise<BackfillResult> {
  const result: BackfillResult = { users: 0, participantRows: 0, withMessages: 0 }

  for (const user of await scanAll(ddb, tables.users)) {
    if (user.listKey === USER_LIST_KEY && user.usernameLower) continue
    result.users++
    if (dryRun) continue
    await ddb.send(
      new UpdateCommand({
        TableName: tables.users,
        Key: { userId: user.userId },
        UpdateExpression: 'SET listKey = :listKey, usernameLower = :usernameLower',
        ExpressionAttributeValues: { ':listKey': USER_LIST_KEY, ':usernameLower': String(user.username).toLowerCase() },
      })
    )
  }

  // Looked up once per conversation, not once per participant row.
  const perConversation = new Map<string, { createdAt?: string; message: Record<string, unknown> | null }>()
  const lookup = async (conversationId: string) => {
    let entry = perConversation.get(conversationId)
    if (!entry) {
      const conversation = await ddb.send(new GetCommand({ TableName: tables.conversations, Key: { conversationId } }))
      entry = {
        createdAt: (conversation.Item as { createdAt?: string } | undefined)?.createdAt,
        message: await latestMessage(ddb, tables.messages, conversationId),
      }
      perConversation.set(conversationId, entry)
    }
    return entry
  }

  for (const row of await scanAll(ddb, tables.participants)) {
    if (row.conversationCreatedAt && row.lastActivityAt) continue
    const { createdAt, message } = await lookup(String(row.conversationId))
    const needsMessage = !row.lastActivityAt && message !== null
    const needsCreatedAt = !row.conversationCreatedAt && createdAt !== undefined
    if (!needsMessage && !needsCreatedAt) continue

    result.participantRows++
    if (needsMessage) result.withMessages++
    if (dryRun) continue

    const sets: string[] = []
    const values: Record<string, unknown> = {}
    if (needsCreatedAt) {
      sets.push('conversationCreatedAt = :createdAt')
      values[':createdAt'] = createdAt
    }
    if (needsMessage) {
      sets.push('lastActivityAt = :at', 'latestMessage = :message')
      values[':at'] = message!.createdAt
      values[':message'] = message
    }
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: tables.participants,
          Key: { conversationId: row.conversationId, userId: row.userId },
          UpdateExpression: `SET ${sets.join(', ')}`,
          // The live code may have written a newer message since the scan.
          ...(needsMessage ? { ConditionExpression: 'attribute_not_exists(lastActivityAt)' } : {}),
          ExpressionAttributeValues: values,
        })
      )
    } catch (err) {
      if (!(err instanceof ConditionalCheckFailedException)) throw err
    }
  }

  return result
}
