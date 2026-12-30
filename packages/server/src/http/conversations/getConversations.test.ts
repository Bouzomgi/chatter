import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from '../../lib/dynamo.js'
import { issueToken } from '../../lib/auth.js'
import { decodeCursor, encodeCursor } from '../../lib/cursor.js'
import { fakeEvent } from '../../test/fakeEvent.js'
import { handler } from './getConversations.js'

const ddbMock = mockClient(ddb)
const token = issueToken('user-1')
const call = (queryStringParameters?: Record<string, string>) =>
  handler(
    fakeEvent({ cookies: [`__Host-token=${token}`], queryStringParameters }),
    {} as never,
    () => undefined
  ) as Promise<{
    statusCode: number
    body: string
  }>

const message = (conversationId: string, createdAt: string) => ({
  conversationId,
  id: `${conversationId}-msg`,
  senderId: 'user-2',
  body: `hello ${conversationId}`,
  createdAt,
  cursor: `${createdAt}#${conversationId}-msg`,
})

const row = (conversationId: string, createdAt: string, extra: object = {}) => ({
  conversationId,
  userId: 'user-1',
  seen: true,
  conversationCreatedAt: '2026-01-01T00:00:00.000Z',
  lastActivityAt: createdAt,
  latestMessage: message(conversationId, createdAt),
  ...extra,
})

// Two queries hit the participants table: the activity index (the page) and the
// base table (a conversation's members).
function setup(rows: object[], lastEvaluatedKey?: object) {
  ddbMock.on(QueryCommand).callsFake((input) =>
    input.IndexName === 'ByActivityIndex'
      ? { Items: rows, LastEvaluatedKey: lastEvaluatedKey }
      : {
          Items: [
            { conversationId: input.ExpressionAttributeValues[':conversationId'], userId: 'user-1', seen: true },
            { conversationId: input.ExpressionAttributeValues[':conversationId'], userId: 'user-2', seen: true },
          ],
        }
  )
  ddbMock.on(BatchGetCommand).resolves({
    Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] },
  })
}

const activityQuery = () =>
  ddbMock.commandCalls(QueryCommand).find((c) => c.args[0].input.IndexName === 'ByActivityIndex')!.args[0].input

beforeEach(() => {
  ddbMock.reset()
})

describe('getConversations handler', () => {
  it('returns 401 with no session', async () => {
    const result = await handler(fakeEvent(), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('returns nothing for a user with no conversations that have messages', async () => {
    setup([])

    expect(JSON.parse((await call()).body)).toEqual({ conversations: [], nextCursor: null })
  })

  it("builds each conversation from its row and the other participants, using the row's unread state", async () => {
    setup([row('convo-1', '2026-01-02T00:00:00.000Z', { seen: false })])

    const { conversations } = JSON.parse((await call()).body)

    expect(conversations).toEqual([
      {
        id: 'convo-1',
        createdAt: '2026-01-01T00:00:00.000Z',
        participants: [{ id: 'user-2', username: 'bob', avatarIndex: 1 }],
        latestMessage: message('convo-1', '2026-01-02T00:00:00.000Z'),
        unread: true,
      },
    ])
  })

  it('keeps the order the index returns (newest activity first)', async () => {
    setup([
      row('newest', '2026-01-05T00:00:00.000Z'),
      row('middle', '2026-01-03T00:00:00.000Z'),
      row('old', '2026-01-02T00:00:00.000Z'),
    ])

    const ids = JSON.parse((await call()).body).conversations.map((c: { id: string }) => c.id)

    expect(ids).toEqual(['newest', 'middle', 'old'])
    expect(activityQuery()).toMatchObject({ ScanIndexForward: false, Limit: 20 })
  })

  it("looks up the page's other participants in one batch", async () => {
    setup([row('a', '2026-01-03T00:00:00.000Z'), row('b', '2026-01-02T00:00:00.000Z')])

    await call()

    const batches = ddbMock.commandCalls(BatchGetCommand)
    expect(batches).toHaveLength(1)
    expect(batches[0].args[0].input.RequestItems!.UsersTableTest.Keys).toEqual([{ userId: 'user-2' }])
  })

  it('falls back to the last-activity time when a row has no creation time yet', async () => {
    setup([row('convo-1', '2026-01-02T00:00:00.000Z', { conversationCreatedAt: undefined })])

    expect(JSON.parse((await call()).body).conversations[0].createdAt).toBe('2026-01-02T00:00:00.000Z')
  })

  it('returns a cursor when there is more, and continues from one', async () => {
    const key = { conversationId: 'old', userId: 'user-1', lastActivityAt: '2026-01-02T00:00:00.000Z' }
    setup([row('old', '2026-01-02T00:00:00.000Z')], key)

    const first = JSON.parse((await call({ limit: '1' })).body)
    expect(decodeCursor(first.nextCursor, Object.keys(key))).toEqual(key)

    ddbMock.resetHistory()
    await call({ limit: '1', cursor: first.nextCursor })
    expect(activityQuery()).toMatchObject({ Limit: 1, ExclusiveStartKey: key })
  })

  it.each([{ limit: '0' }, { limit: '51' }, { limit: 'x' }])('rejects the limit %j', async (params) => {
    expect((await call(params)).statusCode).toBe(400)
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
  })

  it('rejects a cursor that is not one we issued', async () => {
    const bogus = encodeCursor({ conversationId: 'c', userId: 'user-1', lastActivityAt: 1 })!
    const someoneElses = encodeCursor({ conversationId: 'c', userId: 'someone-else', lastActivityAt: 'x' })!

    expect((await call({ cursor: bogus })).statusCode).toBe(400)
    expect((await call({ cursor: someoneElses })).statusCode).toBe(400)
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
    expect((await call({ cursor: 'garbage' })).statusCode).toBe(400)
  })
})
