import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { BatchGetCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from '../../lib/dynamo.js'
import { issueToken } from '../../lib/auth.js'
import { fakeEvent } from '../../test/fakeEvent.js'
import { handler } from './createConversation.js'

const ddbMock = mockClient(ddb)
const token = issueToken('user-1')

beforeEach(() => {
  ddbMock.reset()
})

describe('createConversation handler', () => {
  it('returns 401 with no session', async () => {
    const result = await handler(fakeEvent(), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('rejects starting a conversation with yourself', async () => {
    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-1'] } }),
      {} as never,
      () => undefined
    )
    expect(result).toMatchObject({ statusCode: 400 })
  })

  it('returns 404 when a target user does not exist', async () => {
    ddbMock.on(BatchGetCommand).resolves({ Responses: { UsersTableTest: [] } })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['ghost'] } }),
      {} as never,
      () => undefined
    )
    expect(result).toMatchObject({ statusCode: 404 })
  })

  it('creates a new conversation', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).resolves({})
    ddbMock.on(QueryCommand, { TableName: 'UserConnectionsTableTest' }).resolves({ Items: [] })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 201 })
    const body = JSON.parse((result as { body: string }).body)
    expect(body.participants).toEqual([{ id: 'user-2', username: 'bob', avatarIndex: 1 }])
  })

  it("records the conversation's creation time on each participant row", async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).resolves({})
    ddbMock.on(QueryCommand, { TableName: 'UserConnectionsTableTest' }).resolves({ Items: [] })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
      {} as never,
      () => undefined
    )

    const { createdAt } = JSON.parse((result as { body: string }).body)
    const puts = ddbMock
      .commandCalls(TransactWriteCommand)[0]
      .args[0].input.TransactItems!.filter((i) => i.Put?.TableName === 'ParticipantsTableTest')
    expect(puts).toHaveLength(2)
    for (const p of puts) expect(p.Put!.Item).toMatchObject({ seen: true, conversationCreatedAt: createdAt })
  })

  it("joins everyone's open sockets to a new conversation", async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).resolves({})
    ddbMock.on(PutCommand).resolves({})
    // user-1 (the caller) has one socket open, user-2 has two (two tabs).
    ddbMock.on(QueryCommand, { TableName: 'UserConnectionsTableTest' }).callsFake((input) => ({
      Items:
        input.ExpressionAttributeValues[':userId'] === 'user-1'
          ? [{ connectionId: 'conn-a' }]
          : [{ connectionId: 'conn-b1' }, { connectionId: 'conn-b2' }],
    }))

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
      {} as never,
      () => undefined
    )

    const { id } = JSON.parse((result as { body: string }).body)
    const joined = ddbMock
      .commandCalls(PutCommand, { TableName: 'ConnectionsTableTest' })
      .map((c) => c.args[0].input.Item)
    expect(joined).toHaveLength(3)
    expect(joined).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId: id, connectionId: 'conn-a' }),
        expect.objectContaining({ conversationId: id, connectionId: 'conn-b1' }),
        expect.objectContaining({ conversationId: id, connectionId: 'conn-b2' }),
      ])
    )
    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input).toMatchObject({ TableName: 'UserConnectionsTableTest' })
  })

  it('still succeeds when joining the open sockets fails', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).resolves({})
    // e.g. the lookup table is unreachable: the conversation exists already,
    // so this must not become a 500 for a request that did its job.
    ddbMock.on(QueryCommand).rejects(new Error('dynamodb unavailable'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 201 })
    expect(JSON.parse((result as { body: string }).body).participants).toHaveLength(1)
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
  })

  it('does not touch sockets when the conversation already existed', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      })
    )
    ddbMock
      .on(GetCommand, { TableName: 'ConversationsByKeyTableTest' })
      .resolves({ Item: { conversationId: 'convo-1' } })
    ddbMock
      .on(GetCommand, { TableName: 'ConversationsTableTest' })
      .resolves({ Item: { conversationId: 'convo-1', createdAt: '2026-01-01T00:00:00.000Z' } })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 200 })
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
  })

  it('returns the existing conversation for a repeat participant set', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      })
    )
    ddbMock
      .on(GetCommand, { TableName: 'ConversationsByKeyTableTest' })
      .resolves({ Item: { conversationId: 'convo-1' } })
    ddbMock
      .on(GetCommand, { TableName: 'ConversationsTableTest' })
      .resolves({ Item: { conversationId: 'convo-1', createdAt: '2026-01-01T00:00:00.000Z' } })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 200 })
    const body = JSON.parse((result as { body: string }).body)
    expect(body.id).toBe('convo-1')
  })

  it('rejects a missing or empty participant list with 400', async () => {
    for (const body of [{}, { participantIds: [] }, { participantIds: [''] }]) {
      const result = await handler(
        fakeEvent({ cookies: [`__Host-token=${token}`], body }),
        {} as never,
        () => undefined
      )
      expect(result).toMatchObject({ statusCode: 400 })
    }
  })

  it('rejects more than 20 participants with a clear 400, before touching the database', async () => {
    const participantIds = Array.from({ length: 21 }, (_, i) => `user-${i + 2}`)

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 400 })
    expect(JSON.parse((result as { body: string }).body).error).toContain('at most 20')
    expect(ddbMock.commandCalls(BatchGetCommand)).toHaveLength(0)
  })

  it('accepts exactly 20 participants', async () => {
    const participantIds = Array.from({ length: 20 }, (_, i) => `user-${i + 2}`)
    ddbMock.on(BatchGetCommand).resolves({
      Responses: { UsersTableTest: participantIds.map((userId) => ({ userId, username: userId, avatarIndex: 0 })) },
    })
    ddbMock.on(TransactWriteCommand).resolves({})
    ddbMock.on(QueryCommand, { TableName: 'UserConnectionsTableTest' }).resolves({ Items: [] })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 201 })
  })

  it('treats a repeated participant as one person, not a 404', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock.on(TransactWriteCommand).resolves({})
    ddbMock.on(QueryCommand, { TableName: 'UserConnectionsTableTest' }).resolves({ Items: [] })

    const result = await handler(
      fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2', 'user-2'] } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 201 })
    const keys = ddbMock.commandCalls(BatchGetCommand)[0].args[0].input.RequestItems!.UsersTableTest.Keys
    expect(keys).toEqual([{ userId: 'user-2' }])
    expect(JSON.parse((result as { body: string }).body).participants).toHaveLength(1)
  })

  it('surfaces a transaction failure that is not "already exists"', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
    ddbMock
      .on(TransactWriteCommand)
      .rejects(new TransactionCanceledException({ message: 'cancelled', $metadata: {}, CancellationReasons: [] }))
    // The lookup that would find the existing conversation finds nothing.
    ddbMock.on(GetCommand).resolves({})

    await expect(
      handler(
        fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
        {} as never,
        () => undefined
      )
    ).rejects.toThrow('failed to create or locate conversation')
  })

  describe('daily limit', () => {
    const cancelled = () =>
      new TransactionCanceledException({
        $metadata: {},
        message: 'cancelled',
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      })
    const create = () =>
      handler(
        fakeEvent({ cookies: [`__Host-token=${token}`], body: { participantIds: ['user-2'] } }),
        {} as never,
        () => undefined
      )

    beforeEach(() => {
      ddbMock
        .on(BatchGetCommand)
        .resolves({ Responses: { UsersTableTest: [{ userId: 'user-2', username: 'bob', avatarIndex: 1 }] } })
      ddbMock.on(TransactWriteCommand).rejects(cancelled())
    })

    it('answers 429 once the creator has used it up', async () => {
      ddbMock.on(GetCommand).resolves({})

      expect(await create()).toMatchObject({ statusCode: 429 })
    })

    it('still returns a conversation that already exists', async () => {
      ddbMock
        .on(GetCommand, { TableName: 'ConversationsByKeyTableTest' })
        .resolves({ Item: { conversationId: 'convo-1' } })
      ddbMock
        .on(GetCommand, { TableName: 'ConversationsTableTest' })
        .resolves({ Item: { conversationId: 'convo-1', createdAt: '2026-01-01T00:00:00.000Z' } })

      expect(await create()).toMatchObject({ statusCode: 200 })
    })
  })
})
