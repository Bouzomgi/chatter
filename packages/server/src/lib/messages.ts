import { randomUUID } from 'crypto'
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

export interface Message {
  conversationId: string
  id: string
  senderId: string
  body: string
  createdAt: string
}

export type MessageWithCursor = Message & { cursor: string }

type MessageItem = Message & { sortKey: string }

function toSortKey(message: Message): string {
  return `${message.createdAt}#${message.id}`
}

function fromItem({ sortKey, ...message }: MessageItem): MessageWithCursor {
  return { ...message, cursor: sortKey }
}

// sortKey is `${createdAt}#${id}`: ISO-8601 sorts correctly as a string, so no
// separate index is needed. Live and fetched messages both carry it as `cursor`.
export async function createMessage(
  conversationId: string,
  senderId: string,
  body: string
): Promise<MessageWithCursor> {
  const message: Message = {
    conversationId,
    id: randomUUID(),
    senderId,
    body,
    createdAt: new Date().toISOString(),
  }
  const sortKey = toSortKey(message)

  await ddb.send(
    new PutCommand({
      TableName: TableNames.messages,
      Item: { ...message, sortKey },
    })
  )

  return { ...message, cursor: sortKey }
}

export async function listMessages(
  conversationId: string,
  limit: number,
  beforeCursor?: string
): Promise<{ messages: MessageWithCursor[]; hasMore: boolean }> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TableNames.messages,
      KeyConditionExpression: beforeCursor
        ? 'conversationId = :conversationId AND sortKey < :before'
        : 'conversationId = :conversationId',
      ExpressionAttributeValues: {
        ':conversationId': conversationId,
        ...(beforeCursor ? { ':before': beforeCursor } : {}),
      },
      ScanIndexForward: false,
      Limit: limit + 1,
    })
  )

  const items = (result.Items ?? []) as MessageItem[]
  // A query also stops at 1 MB, which a page of long messages can reach first.
  const hasMore = items.length > limit || result.LastEvaluatedKey !== undefined
  const messages = items.slice(0, limit).reverse().map(fromItem)
  return { messages, hasMore }
}
