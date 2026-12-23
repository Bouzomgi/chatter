import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'
import {
  forgetConnectionUser,
  joinConversation,
  getConnectionIdsForUser,
  joinUsersConnectionsToConversation,
  rememberConnectionUser,
} from './connections.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

describe('getConnectionIdsForUser', () => {
  it("lists a user's open sockets from the user-connections table", async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [{ connectionId: 'c1' }, { connectionId: 'c2' }] })

    expect(await getConnectionIdsForUser('user-1')).toEqual(['c1', 'c2'])

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input).toMatchObject({
      TableName: 'UserConnectionsTableTest',
      ExpressionAttributeValues: { ':userId': 'user-1' },
    })
    // A table of its own, not an index (a new index can't be read while it backfills).
    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input.IndexName).toBeUndefined()
  })

  it('returns an empty list for a user with no open sockets', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })
    expect(await getConnectionIdsForUser('user-1')).toEqual([])

    ddbMock.on(QueryCommand).resolves({})
    expect(await getConnectionIdsForUser('user-1')).toEqual([])
  })
})

describe('joinUsersConnectionsToConversation', () => {
  it('joins every socket of every listed user', async () => {
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(QueryCommand).callsFake((input) => ({
      Items:
        input.ExpressionAttributeValues[':userId'] === 'u1'
          ? [{ connectionId: 'a' }]
          : [{ connectionId: 'b' }, { connectionId: 'c' }],
    }))

    await joinUsersConnectionsToConversation('convo-1', ['u1', 'u2'])

    const items = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item)
    expect(items).toHaveLength(3)
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId: 'convo-1', connectionId: 'a' }),
        expect.objectContaining({ conversationId: 'convo-1', connectionId: 'b' }),
        expect.objectContaining({ conversationId: 'convo-1', connectionId: 'c' }),
      ]),
    )
  })

  it('does nothing when nobody is connected', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    await joinUsersConnectionsToConversation('convo-1', ['u1', 'u2'])

    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
  })
})

describe('remembering and forgetting a connection', () => {
  it('records the owner in both directions', async () => {
    ddbMock.on(PutCommand).resolves({})

    await rememberConnectionUser('conn-1', 'user-1')

    const puts = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input)
    expect(puts).toHaveLength(2)
    expect(puts.find((p) => p.TableName === 'ConnectionUsersTableTest')?.Item).toMatchObject({
      connectionId: 'conn-1',
      userId: 'user-1',
    })
    expect(puts.find((p) => p.TableName === 'UserConnectionsTableTest')?.Item).toMatchObject({
      userId: 'user-1',
      connectionId: 'conn-1',
    })
  })

  it('forgets both directions, using the owner it was given', async () => {
    ddbMock.on(DeleteCommand).resolves({})

    await forgetConnectionUser('conn-1', 'user-1')

    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0)
    const deletes = ddbMock.commandCalls(DeleteCommand).map((c) => c.args[0].input)
    expect(deletes).toHaveLength(2)
    expect(deletes.find((d) => d.TableName === 'UserConnectionsTableTest')?.Key).toEqual({
      userId: 'user-1',
      connectionId: 'conn-1',
    })
  })

  it('looks the owner up when it was not given one', async () => {
    ddbMock.on(GetCommand).resolves({ Item: { connectionId: 'conn-1', userId: 'user-9' } })
    ddbMock.on(DeleteCommand).resolves({})

    await forgetConnectionUser('conn-1')

    expect(
      ddbMock.commandCalls(DeleteCommand).find((c) => c.args[0].input.TableName === 'UserConnectionsTableTest')?.args[0]
        .input.Key,
    ).toEqual({ userId: 'user-9', connectionId: 'conn-1' })
  })

  it('still clears the connection when its owner is unknown', async () => {
    ddbMock.on(GetCommand).resolves({})
    ddbMock.on(DeleteCommand).resolves({})

    await forgetConnectionUser('conn-1')

    const deletes = ddbMock.commandCalls(DeleteCommand).map((c) => c.args[0].input.TableName)
    expect(deletes).toEqual(['ConnectionUsersTableTest'])
  })
})

describe('connection row expiry', () => {
  const THREE_HOURS = 3 * 60 * 60

  function expectExpiresInAbout3Hours(item: Record<string, unknown>) {
    const now = Math.floor(Date.now() / 1000)
    expect(item.expiresAt).toBeGreaterThan(now + THREE_HOURS - 60)
    expect(item.expiresAt).toBeLessThanOrEqual(now + THREE_HOURS)
  }

  it('stamps a conversation membership row with an expiry', async () => {
    ddbMock.on(PutCommand).resolves({})

    await joinConversation('convo-1', 'c1')

    expectExpiresInAbout3Hours(ddbMock.commandCalls(PutCommand)[0].args[0].input.Item!)
  })

  it('stamps both user/connection rows with an expiry', async () => {
    ddbMock.on(PutCommand).resolves({})

    await rememberConnectionUser('c1', 'user-1')

    const puts = ddbMock.commandCalls(PutCommand)
    expect(puts.map((c) => c.args[0].input.TableName).sort()).toEqual([
      'ConnectionUsersTableTest',
      'UserConnectionsTableTest',
    ])
    for (const call of puts) expectExpiresInAbout3Hours(call.args[0].input.Item!)
  })
})
