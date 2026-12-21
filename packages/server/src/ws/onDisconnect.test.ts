import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { DeleteCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyWebsocketEventV2 } from 'aws-lambda'
import { ddb } from '../lib/dynamo.js'
import { handler } from './onDisconnect.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

function fakeEvent(connectionId = 'conn-1'): APIGatewayProxyWebsocketEventV2 {
  return { requestContext: { connectionId } } as unknown as APIGatewayProxyWebsocketEventV2
}

describe('onDisconnect handler', () => {
  it('is a no-op when the connection was never recorded', async () => {
    ddbMock.on(GetCommand).resolves({})

    const result = await handler(fakeEvent(), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0)
  })

  it('leaves every conversation and forgets the connection', async () => {
    ddbMock.on(GetCommand).resolves({ Item: { connectionId: 'conn-1', userId: 'user-1' } })
    ddbMock.on(QueryCommand).resolves({ Items: [{ conversationId: 'convo-1' }, { conversationId: 'convo-2' }] })
    ddbMock.on(DeleteCommand).resolves({})

    const result = await handler(fakeEvent(), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    // the connection's owner (both directions), then one per conversation left
    const deletes = ddbMock.commandCalls(DeleteCommand)
    expect(deletes).toHaveLength(4)
    expect(deletes.find((c) => c.args[0].input.TableName === 'UserConnectionsTableTest')?.args[0].input.Key).toEqual({
      userId: 'user-1',
      connectionId: 'conn-1',
    })
    // The owner is already known, so there's no second lookup.
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(1)
  })
})
