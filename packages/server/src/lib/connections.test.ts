import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'
import { getConnectionIdsForUser, joinUsersConnectionsToConversation } from './connections.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

describe('getConnectionIdsForUser', () => {
  it("lists a user's open sockets through the by-user index", async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [{ connectionId: 'c1' }, { connectionId: 'c2' }] })

    expect(await getConnectionIdsForUser('user-1')).toEqual(['c1', 'c2'])

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input).toMatchObject({
      TableName: 'ConnectionUsersTableTest',
      IndexName: 'ByUserIndex',
      ExpressionAttributeValues: { ':userId': 'user-1' },
    })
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
      Items: input.ExpressionAttributeValues[':userId'] === 'u1' ? [{ connectionId: 'a' }] : [{ connectionId: 'b' }, { connectionId: 'c' }],
    }))

    await joinUsersConnectionsToConversation('convo-1', ['u1', 'u2'])

    const items = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item)
    expect(items).toHaveLength(3)
    expect(items).toEqual(
      expect.arrayContaining([
        { conversationId: 'convo-1', connectionId: 'a' },
        { conversationId: 'convo-1', connectionId: 'b' },
        { conversationId: 'convo-1', connectionId: 'c' },
      ]),
    )
  })

  it('does nothing when nobody is connected', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    await joinUsersConnectionsToConversation('convo-1', ['u1', 'u2'])

    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0)
  })
})
