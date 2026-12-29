import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from '../../lib/dynamo.js'
import { issueToken } from '../../lib/auth.js'
import { decodeCursor, encodeCursor } from '../../lib/cursor.js'
import { fakeEvent } from '../../test/fakeEvent.js'
import { handler } from './getUsers.js'

const ddbMock = mockClient(ddb)
const token = issueToken('caller')
const call = (queryStringParameters?: Record<string, string>) =>
  handler(
    fakeEvent({ cookies: [`__Host-token=${token}`], queryStringParameters }),
    {} as never,
    () => undefined
  ) as Promise<{
    statusCode: number
    body: string
  }>

const KEY = { userId: 'user-9', listKey: 'USERS', usernameLower: 'zed' }

beforeEach(() => {
  ddbMock.reset()
})

describe('getUsers handler', () => {
  it('returns 401 with no session', async () => {
    const result = await handler(fakeEvent(), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('returns a page of users from the alphabetical index, without private fields', async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [
        { userId: 'user-2', username: 'alice', avatarIndex: 1, listKey: 'USERS', usernameLower: 'alice' },
        { userId: 'user-1', username: 'Zeta', avatarIndex: 0, listKey: 'USERS', usernameLower: 'zeta' },
      ],
      LastEvaluatedKey: KEY,
    })

    const result = await call()

    expect(result.statusCode).toBe(200)
    const body = JSON.parse(result.body)
    expect(body.users).toEqual([
      { id: 'user-2', username: 'alice', avatarIndex: 1 },
      { id: 'user-1', username: 'Zeta', avatarIndex: 0 },
    ])
    expect(decodeCursor(body.nextCursor, Object.keys(KEY))).toEqual(KEY)
  })

  it('queries the alphabetical index, excluding the caller, 30 at a time by default', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    await call()

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input).toMatchObject({
      IndexName: 'ByUsernameIndex',
      KeyConditionExpression: 'listKey = :listKey',
      FilterExpression: 'userId <> :userId',
      ExpressionAttributeValues: { ':listKey': 'USERS', ':userId': 'caller' },
      Limit: 30,
      ExclusiveStartKey: undefined,
    })
  })

  it('has no cursor on the last page', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    expect(JSON.parse((await call()).body)).toEqual({ users: [], nextCursor: null })
  })

  it('continues from the cursor and honors the limit', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] })

    await call({ limit: '5', cursor: encodeCursor(KEY)! })

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input).toMatchObject({ Limit: 5, ExclusiveStartKey: KEY })
  })

  it.each([{ limit: '0' }, { limit: '101' }, { limit: 'abc' }])('rejects the limit %j', async (params) => {
    expect((await call(params)).statusCode).toBe(400)
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
  })

  it('rejects a cursor that is not one we issued', async () => {
    const bogus = Buffer.from(JSON.stringify({ TableName: 'x' })).toString('base64url')

    expect((await call({ cursor: bogus })).statusCode).toBe(400)
    expect((await call({ cursor: 'garbage' })).statusCode).toBe(400)
    expect((await call({ cursor: encodeCursor({ ...KEY, listKey: 'OTHER' })! })).statusCode).toBe(400)
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0)
  })
})
