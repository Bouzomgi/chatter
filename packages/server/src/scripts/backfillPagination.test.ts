import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { backfillPagination, type Tables } from './backfillPagination.js'

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}))
const ddbMock = mockClient(client)

const T: Tables = { users: 'users', participants: 'participants', conversations: 'conversations', messages: 'messages' }

const MSG = { conversationId: 'c1', id: 'm1', senderId: 'u1', body: 'hi', createdAt: '2026-01-01T00:00:05.000Z' }

function setup(users: object[], participants: object[]) {
  ddbMock.on(ScanCommand, { TableName: 'users' }).resolves({ Items: users })
  ddbMock.on(ScanCommand, { TableName: 'participants' }).resolves({ Items: participants })
  ddbMock.on(GetCommand).callsFake((input) => ({
    Item: { conversationId: input.Key.conversationId, createdAt: '2026-01-01T00:00:00.000Z' },
  }))
  ddbMock.on(QueryCommand).callsFake((input) => ({
    Items:
      input.ExpressionAttributeValues[':conversationId'] === 'c1' ? [{ ...MSG, sortKey: `${MSG.createdAt}#m1` }] : [],
  }))
  ddbMock.on(UpdateCommand).resolves({})
}

const updates = (table: string) =>
  ddbMock
    .commandCalls(UpdateCommand)
    .filter((c) => c.args[0].input.TableName === table)
    .map((c) => c.args[0].input)

beforeEach(() => {
  ddbMock.reset()
})

describe('backfillPagination', () => {
  it('gives users the list keys, lowercasing the username', async () => {
    setup([{ userId: 'u1', username: 'Alice' }], [])

    const r = await backfillPagination(client, T, { dryRun: false })

    expect(r.users).toBe(1)
    expect(updates('users')[0]).toMatchObject({
      Key: { userId: 'u1' },
      ExpressionAttributeValues: { ':listKey': 'USERS', ':usernameLower': 'alice' },
    })
  })

  it('skips users that already have them', async () => {
    setup([{ userId: 'u1', username: 'Alice', listKey: 'USERS', usernameLower: 'alice' }], [])

    expect((await backfillPagination(client, T, { dryRun: false })).users).toBe(0)
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
  })

  it("copies a conversation's latest message and creation time onto each participant row", async () => {
    setup(
      [],
      [
        { conversationId: 'c1', userId: 'u1', seen: true },
        { conversationId: 'c1', userId: 'u2', seen: false },
      ]
    )

    const r = await backfillPagination(client, T, { dryRun: false })

    expect(r).toEqual({ users: 0, participantRows: 2, withMessages: 2 })
    const [first] = updates('participants')
    expect(first.ExpressionAttributeValues).toMatchObject({
      ':createdAt': '2026-01-01T00:00:00.000Z',
      ':at': MSG.createdAt,
      ':message': { ...MSG, cursor: `${MSG.createdAt}#m1` },
    })
    // looked up once per conversation, not once per row
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(1)
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(1)
  })

  it('only records the creation time for a conversation with no messages, so it stays out of the list', async () => {
    setup([], [{ conversationId: 'c-empty', userId: 'u1', seen: true }])

    const r = await backfillPagination(client, T, { dryRun: false })

    expect(r).toEqual({ users: 0, participantRows: 1, withMessages: 0 })
    const [u] = updates('participants')
    expect(u.UpdateExpression).toBe('SET conversationCreatedAt = :createdAt')
    expect(u.ConditionExpression).toBeUndefined()
  })

  it('never overwrites a message the live code has written since the scan', async () => {
    setup([], [{ conversationId: 'c1', userId: 'u1', seen: true, conversationCreatedAt: 'x' }])
    ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: 'newer', $metadata: {} }))

    await expect(backfillPagination(client, T, { dryRun: false })).resolves.toMatchObject({ participantRows: 1 })
    expect(updates('participants')[0].ConditionExpression).toBe('attribute_not_exists(lastActivityAt)')
  })

  it('skips rows that are already complete', async () => {
    setup([], [{ conversationId: 'c1', userId: 'u1', conversationCreatedAt: 'x', lastActivityAt: 'y' }])

    expect((await backfillPagination(client, T, { dryRun: false })).participantRows).toBe(0)
  })

  it('writes nothing on a dry run, but reports what it would do', async () => {
    setup([{ userId: 'u1', username: 'Alice' }], [{ conversationId: 'c1', userId: 'u1', seen: true }])

    const r = await backfillPagination(client, T, { dryRun: true })

    expect(r).toEqual({ users: 1, participantRows: 1, withMessages: 1 })
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0)
  })

  it('still fails on any other error', async () => {
    setup([{ userId: 'u1', username: 'Alice' }], [])
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'))

    await expect(backfillPagination(client, T, { dryRun: false })).rejects.toThrow('throttled')
  })
})
