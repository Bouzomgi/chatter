import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import bcrypt from 'bcryptjs'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from '../../lib/dynamo.js'
import { fakeEvent } from '../../test/fakeEvent.js'
import { handler } from './login.js'

const ddbMock = mockClient(ddb)

const USER = {
  userId: 'user-1',
  username: 'alice',
  email: 'alice@example.com',
  passwordHash: bcrypt.hashSync('hunter2', 12),
  avatarIndex: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
}

beforeEach(() => {
  ddbMock.reset()
})

const login = (body: unknown) => handler(fakeEvent({ body }), {} as never, () => undefined)

describe('login handler', () => {
  it('logs in with correct credentials', async () => {
    ddbMock
      .on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'alice' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await login({ username: 'alice', password: 'hunter2' })

    expect(result).toMatchObject({ statusCode: 200 })
    const body = JSON.parse((result as { body: string }).body)
    expect(body).toMatchObject({ username: 'alice', avatarIndex: 3 })
    expect((result as { cookies: string[] }).cookies[0]).toMatch(/^__Host-token=/)
  })

  it('finds the account whatever the casing or spacing of the username', async () => {
    ddbMock
      .on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'alice' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    expect(await login({ username: '  ALICE ', password: 'hunter2' })).toMatchObject({ statusCode: 200 })
  })

  it('answers an unknown username and a wrong password identically', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'nobody' } }).resolves({})
    ddbMock
      .on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'alice' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const unknown = await login({ username: 'nobody', password: 'hunter2' })
    const wrong = await login({ username: 'alice', password: 'wrong' })

    expect(unknown).toMatchObject({ statusCode: 401 })
    expect(unknown).toEqual(wrong)
  })

  it('checks a password even when there is no such user, so timing gives nothing away', async () => {
    const compare = vi.spyOn(bcrypt, 'compare')
    ddbMock.on(UpdateCommand).resolves({})
    ddbMock.on(GetCommand).resolves({})

    await handler(fakeEvent({ body: { username: 'nobody', password: 'whatever-1' } }), {} as never, () => undefined)

    expect(compare).toHaveBeenCalledWith('whatever-1', expect.stringMatching(/^\$2b\$12\$/))
    compare.mockRestore()
  })

  it('clears the count of attempts on success, but not on a wrong password', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByUsernameTableTest' }).resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    await login({ username: 'alice', password: 'wrong' })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0)

    await login({ username: 'alice', password: 'hunter2' })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(1)
  })

  it('refuses a locked username with 429, even with the right password', async () => {
    const locked = new ConditionalCheckFailedException({ message: 'no', $metadata: {} })
    ddbMock.on(UpdateCommand).rejects(locked)
    ddbMock.on(PutCommand).rejects(locked)

    const result = await login({ username: 'alice', password: 'hunter2' })

    expect(result).toMatchObject({ statusCode: 429 })
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0)
  })

  it('does not accept an email as the username', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByUsernameTableTest' }).resolves({})

    expect(await login({ username: USER.email, password: 'hunter2' })).toMatchObject({ statusCode: 401 })
  })

  it('rejects a body with missing fields with 400', async () => {
    for (const body of [{}, { username: 'alice' }, { password: 'hunter2' }, { username: '   ', password: 'x' }]) {
      expect(await login(body)).toMatchObject({ statusCode: 400 })
    }
  })
})
