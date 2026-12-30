import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'
import { listMessages } from './messages.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

const item = (n: number) => ({
  conversationId: 'convo-1',
  sortKey: `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z#m${n}`,
  id: `m${n}`,
  senderId: 'user-1',
  body: `message ${n}`,
  createdAt: `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z`,
})

describe('listMessages', () => {
  it('queries newest first, and returns a page oldest-first with a cursor on each message', async () => {
    // DynamoDB returns newest first because ScanIndexForward is false.
    ddbMock.on(QueryCommand).resolves({ Items: [item(3), item(2), item(1)] })

    const { messages, hasMore } = await listMessages('convo-1', 5)

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input).toMatchObject({ ScanIndexForward: false })
    expect(messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(messages[0].cursor).toBe(item(1).sortKey)
    expect(hasMore).toBe(false)
  })

  it('reports more pages when it fetched past the limit, and drops the extra', async () => {
    // Asks for limit + 1 to find out whether there is another page.
    ddbMock.on(QueryCommand).resolves({ Items: [item(3), item(2), item(1)] })

    const { messages, hasMore } = await listMessages('convo-1', 2)

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input.Limit).toBe(3)
    expect(hasMore).toBe(true)
    expect(messages.map((m) => m.id)).toEqual(['m2', 'm3'])
  })

  it('reports more pages when the query was cut short of the limit', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [item(3)], LastEvaluatedKey: { sortKey: item(3).sortKey } })

    expect((await listMessages('convo-1', 50)).hasMore).toBe(true)
  })

  it('only looks before the cursor when paging backwards', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    await listMessages('convo-1', 50, item(10).sortKey)

    const input = ddbMock.commandCalls(QueryCommand)[0].args[0].input
    expect(input.KeyConditionExpression).toContain('sortKey < :before')
    expect(input.ExpressionAttributeValues).toMatchObject({ ':before': item(10).sortKey })
  })

  it('does not constrain the sort key for the first page', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    await listMessages('convo-1', 50)

    const input = ddbMock.commandCalls(QueryCommand)[0].args[0].input
    expect(input.KeyConditionExpression).not.toContain('sortKey')
    expect(input.ExpressionAttributeValues).not.toHaveProperty(':before')
  })
})
