import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyWebsocketEventV2 } from 'aws-lambda'
import { ddb } from '../lib/dynamo.js'
import { issueToken, issueWsTicket } from '../lib/auth.js'
import { handler } from './onConnect.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

function fakeEvent(opts: { token?: string; connectionId?: string }): APIGatewayProxyWebsocketEventV2 {
  return {
    queryStringParameters: opts.token ? { token: opts.token } : undefined,
    requestContext: { connectionId: opts.connectionId ?? 'conn-1' },
  } as unknown as APIGatewayProxyWebsocketEventV2
}

describe('onConnect handler', () => {
  it('rejects a connection with no token', async () => {
    const result = await handler(fakeEvent({}), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('rejects a connection with an invalid token', async () => {
    const result = await handler(fakeEvent({ token: 'not-a-real-jwt' }), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('rejects a session token: only a WebSocket ticket opens a socket', async () => {
    const result = await handler(
      fakeEvent({ token: issueToken('user-1'), connectionId: 'conn-1' }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 401 })
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
  })

  it('rejects an expired ticket', async () => {
    const result = await handler(
      fakeEvent({ token: issueWsTicket('user-1', '-1s'), connectionId: 'conn-1' }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('joins every conversation the user is a participant in', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [{ conversationId: 'convo-1' }, { conversationId: 'convo-2' }] })
    ddbMock.on(PutCommand).resolves({})

    const token = issueWsTicket('user-1')
    const result = await handler(fakeEvent({ token, connectionId: 'conn-1' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    const putCalls = ddbMock.commandCalls(PutCommand)
    // the connection's owner (both directions), then one per conversation joined
    expect(putCalls).toHaveLength(4)
    const tables = putCalls.map((c) => c.args[0].input.TableName)
    expect(tables).toContain('ConnectionUsersTableTest')
    expect(tables).toContain('UserConnectionsTableTest')
    expect(tables.filter((t) => t === 'ConnectionsTableTest')).toHaveLength(2)
  })

  it('joins very many conversations a few at a time', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => ({ conversationId: `convo-${i}` }))
    ddbMock.on(QueryCommand).resolves({ Items: ids })
    ddbMock.on(QueryCommand, { TableName: 'UserConnectionsTableTest' }).resolves({ Items: [] })
    let running = 0
    let most = 0
    ddbMock.on(PutCommand, { TableName: 'ConnectionsTableTest' }).callsFake(async () => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 1))
      running--
      return {}
    })

    const token = issueWsTicket('user-1')
    await handler(fakeEvent({ token, connectionId: 'conn-1' }), {} as never, () => undefined)

    expect(ddbMock.commandCalls(PutCommand, { TableName: 'ConnectionsTableTest' })).toHaveLength(200)
    expect(most).toBe(25)
  })

  it('forgets the connection when a later step fails, so it stops counting', async () => {
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(QueryCommand).rejects(new Error('throttled'))

    const token = issueWsTicket('user-1')
    await expect(handler(fakeEvent({ token }), {} as never, () => undefined)).rejects.toThrow('throttled')

    expect(ddbMock.commandCalls(DeleteCommand).map((c) => c.args[0].input.TableName)).toEqual(
      expect.arrayContaining(['ConnectionUsersTableTest', 'UserConnectionsTableTest'])
    )
  })

  const openConnections = (count: number) =>
    ddbMock
      .on(QueryCommand, { TableName: 'UserConnectionsTableTest' })
      .resolves({ Items: Array.from({ length: count }, (_, i) => ({ connectionId: `conn-${i}` })) })

  const connect = () =>
    handler(fakeEvent({ token: issueWsTicket('user-1'), connectionId: 'conn-1' }), {} as never, () => undefined)

  it('accepts the last connection under the per-user limit', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })
    openConnections(20)

    expect(await connect()).toMatchObject({ statusCode: 200 })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0)
  })

  it('refuses one past the limit, and removes what it had recorded', async () => {
    openConnections(21)

    expect(await connect()).toMatchObject({ statusCode: 429 })
    expect(ddbMock.commandCalls(DeleteCommand).map((c) => c.args[0].input.TableName)).toEqual(
      expect.arrayContaining(['ConnectionUsersTableTest', 'UserConnectionsTableTest'])
    )
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(2)
  })
})
