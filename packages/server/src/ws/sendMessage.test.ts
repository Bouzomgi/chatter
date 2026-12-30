import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import {
  ApiGatewayManagementApiClient,
  GoneException,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi'
import type { APIGatewayProxyWebsocketEventV2 } from 'aws-lambda'
import { ddb } from '../lib/dynamo.js'
import { handler } from './sendMessage.js'

const ddbMock = mockClient(ddb)
const apiGwMock = mockClient(ApiGatewayManagementApiClient)

beforeEach(() => {
  ddbMock.reset()
  apiGwMock.reset()
})

function fakeEvent(body: unknown, connectionId = 'sender-conn'): APIGatewayProxyWebsocketEventV2 {
  return {
    body: JSON.stringify(body),
    requestContext: { connectionId, domainName: 'abc123.execute-api.us-east-1.amazonaws.com', stage: 'prod' },
  } as unknown as APIGatewayProxyWebsocketEventV2
}

describe('sendMessage handler', () => {
  it('rejects an unrecognized connection with 401', async () => {
    ddbMock.on(GetCommand).resolves({})

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('rejects an invalid payload with 400', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })

    const result = await handler(fakeEvent({ conversationId: 'convo-1' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 400 })
  })

  it('refuses a sender over the per-minute limit with 429, saving nothing', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ $metadata: {}, message: 'full' }))
    ddbMock.on(GetCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Item: {} })

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 429 })
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
  })

  it('rejects a non-participant with 403', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock.on(GetCommand, { TableName: 'ParticipantsTableTest' }).resolves({})

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 403 })
  })

  it('persists the message and broadcasts to every listener', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock
      .on(GetCommand, { TableName: 'ParticipantsTableTest' })
      .resolves({ Item: { conversationId: 'convo-1', userId: 'user-1' } })
    ddbMock
      .on(QueryCommand, { TableName: 'ConnectionsTableTest' })
      .resolves({ Items: [{ connectionId: 'sender-conn' }, { connectionId: 'other-conn' }] })
    ddbMock.on(QueryCommand, { TableName: 'ParticipantsTableTest' }).resolves({
      Items: [
        { conversationId: 'convo-1', userId: 'user-1', seen: true },
        { conversationId: 'convo-1', userId: 'user-2', seen: true },
      ],
    })
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(UpdateCommand).resolves({})
    apiGwMock.on(PostToConnectionCommand).resolves({})

    const result = await handler(
      fakeEvent({ conversationId: 'convo-1', body: '  hello  ' }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 200 })

    const putCall = ddbMock.commandCalls(PutCommand)[0]
    expect(putCall.args[0].input.Item).toMatchObject({ conversationId: 'convo-1', senderId: 'user-1', body: 'hello' })

    expect(apiGwMock.commandCalls(PostToConnectionCommand)).toHaveLength(2)

    // every participant's row gets the message; only the other one is marked unread
    const updates = ddbMock
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .filter((u) => u.TableName === 'ParticipantsTableTest')
    expect(updates).toHaveLength(2)
    const byUser = Object.fromEntries(updates.map((u) => [u.Key!.userId, u]))
    expect(byUser['user-1'].ExpressionAttributeValues).not.toHaveProperty(':seen')
    expect(byUser['user-2'].ExpressionAttributeValues).toMatchObject({ ':seen': false })
    expect(byUser['user-2'].ExpressionAttributeValues![':message']).toMatchObject({ body: 'hello', senderId: 'user-1' })
  })

  // A client that gets a message for a conversation it doesn't know refetches
  // its list at once, so the conversation has to be listable by then.
  it('records the message on the conversation before pushing it to anyone', async () => {
    const events: string[] = []
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock.on(GetCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Item: {} })
    ddbMock.on(QueryCommand, { TableName: 'ConnectionsTableTest' }).resolves({ Items: [] })
    ddbMock.on(QueryCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Items: [{ userId: 'user-1' }] })
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(UpdateCommand).resolves({})
    ddbMock.on(UpdateCommand, { TableName: 'ParticipantsTableTest' }).callsFake(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      events.push('recorded')
      return {}
    })
    apiGwMock.on(PostToConnectionCommand).callsFake(() => {
      events.push('pushed')
      return {}
    })

    await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(events).toEqual(['recorded', 'pushed'])
  })

  it('still pushes the saved message when recording it fails, then reports the failure', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock.on(GetCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Item: {} })
    ddbMock.on(QueryCommand, { TableName: 'ConnectionsTableTest' }).resolves({ Items: [] })
    ddbMock.on(QueryCommand, { TableName: 'ParticipantsTableTest' }).rejects(new Error('boom'))
    ddbMock.on(PutCommand).resolves({})
    apiGwMock.on(PostToConnectionCommand).resolves({})

    await expect(
      handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)
    ).rejects.toThrow('boom')
    expect(apiGwMock.commandCalls(PostToConnectionCommand)).toHaveLength(1)
  })

  it('drops a stale connection that has gone away', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock
      .on(GetCommand, { TableName: 'ParticipantsTableTest' })
      .resolves({ Item: { conversationId: 'convo-1', userId: 'user-1' } })
    ddbMock
      .on(QueryCommand, { TableName: 'ConnectionsTableTest' })
      .resolves({ Items: [{ connectionId: 'stale-conn' }] })
    ddbMock
      .on(QueryCommand, { TableName: 'ParticipantsTableTest' })
      .resolves({ Items: [{ conversationId: 'convo-1', userId: 'user-1', seen: true }] })
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(UpdateCommand).resolves({})
    ddbMock.on(DeleteCommand).resolves({})
    // Only the stale connection is actually gone — the sender's own
    // connection (always included in the fan-out) is still fine.
    apiGwMock
      .on(PostToConnectionCommand, { ConnectionId: 'stale-conn' })
      .rejects(new GoneException({ message: 'gone', $metadata: {} }))
    apiGwMock.on(PostToConnectionCommand, { ConnectionId: 'sender-conn' }).resolves({})

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    // Leaves the conversation, then forgets the connection in both directions: stale-conn only.
    const deletes = ddbMock.commandCalls(DeleteCommand)
    expect(deletes).toHaveLength(3)
    expect(deletes.map((c) => c.args[0].input.TableName).sort()).toEqual([
      'ConnectionUsersTableTest',
      'ConnectionsTableTest',
      'UserConnectionsTableTest',
    ])
  })

  it('keeps a connection that 410s only because it is still connecting', async () => {
    ddbMock
      .on(GetCommand, { TableName: 'ConnectionUsersTableTest' })
      .resolves({ Item: { userId: 'user-1', connectedAt: new Date().toISOString() } })
    ddbMock.on(GetCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Item: {} })
    ddbMock.on(QueryCommand, { TableName: 'ConnectionsTableTest' }).resolves({ Items: [{ connectionId: 'new-conn' }] })
    ddbMock.on(QueryCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Items: [] })
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(UpdateCommand).resolves({})
    apiGwMock.on(PostToConnectionCommand).resolves({})
    apiGwMock
      .on(PostToConnectionCommand, { ConnectionId: 'new-conn' })
      .rejects(new GoneException({ message: 'gone', $metadata: {} }))

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0)
  })

  it('still delivers to the others when cleaning up a closed connection fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock.on(GetCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Item: {} })
    ddbMock.on(QueryCommand, { TableName: 'ConnectionsTableTest' }).resolves({ Items: [{ connectionId: 'stale' }] })
    ddbMock.on(QueryCommand, { TableName: 'ParticipantsTableTest' }).resolves({ Items: [] })
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(UpdateCommand).resolves({})
    ddbMock.on(DeleteCommand).rejects(new Error('throttled'))
    apiGwMock.on(PostToConnectionCommand).resolves({})
    apiGwMock
      .on(PostToConnectionCommand, { ConnectionId: 'stale' })
      .rejects(new GoneException({ message: 'gone', $metadata: {} }))

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    expect(consoleError).toHaveBeenCalled()
  })

  it('rejects a body that is not JSON with 400, not a 500', async () => {
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    const event = { ...fakeEvent({}), body: '{not json' } as APIGatewayProxyWebsocketEventV2

    const result = await handler(event, {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 400 })
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
  })

  it('still succeeds, and delivers to the others, when one connection fails to receive', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    ddbMock.on(GetCommand, { TableName: 'ConnectionUsersTableTest' }).resolves({ Item: { userId: 'user-1' } })
    ddbMock
      .on(GetCommand, { TableName: 'ParticipantsTableTest' })
      .resolves({ Item: { conversationId: 'convo-1', userId: 'user-1' } })
    ddbMock
      .on(QueryCommand, { TableName: 'ConnectionsTableTest' })
      .resolves({ Items: [{ connectionId: 'flaky-conn' }] })
    ddbMock
      .on(QueryCommand, { TableName: 'ParticipantsTableTest' })
      .resolves({ Items: [{ conversationId: 'convo-1', userId: 'user-1', seen: true }] })
    ddbMock.on(PutCommand).resolves({})
    ddbMock.on(UpdateCommand).resolves({})
    apiGwMock.on(PostToConnectionCommand, { ConnectionId: 'flaky-conn' }).rejects(new Error('throttled'))
    apiGwMock.on(PostToConnectionCommand, { ConnectionId: 'sender-conn' }).resolves({})

    const result = await handler(fakeEvent({ conversationId: 'convo-1', body: 'hi' }), {} as never, () => undefined)

    // The message is saved once, the sender still gets it, and the failure is
    // logged rather than raised (a raised error invites a duplicate retry).
    expect(result).toMatchObject({ statusCode: 200 })
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(1)
    expect(apiGwMock.commandCalls(PostToConnectionCommand, { ConnectionId: 'sender-conn' })).toHaveLength(1)
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })
})
