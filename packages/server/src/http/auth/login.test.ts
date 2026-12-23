import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import bcrypt from 'bcryptjs'
import { GetCommand } from '@aws-sdk/lib-dynamodb'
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

describe('login handler', () => {
  it('logs in with correct credentials', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByEmailTableTest' }).resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await handler(
      fakeEvent({ body: { email: USER.email, password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 200 })
    const body = JSON.parse((result as { body: string }).body)
    expect(body).toMatchObject({ username: 'alice', avatarIndex: 3 })
    expect((result as { cookies: string[] }).cookies[0]).toMatch(/^token=/)
  })

  it('finds the account whatever the casing or spacing of the email', async () => {
    ddbMock
      .on(GetCommand, { TableName: 'UsersByEmailTableTest', Key: { email: 'alice@example.com' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await handler(
      fakeEvent({ body: { email: '  Alice@Example.COM ', password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 200 })
  })

  it('still finds an account stored before emails were normalized', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByEmailTableTest' }).resolves({})
    ddbMock
      .on(GetCommand, { TableName: 'UsersByEmailTableTest', Key: { email: 'Alice@Example.com' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await handler(
      fakeEvent({ body: { email: 'Alice@Example.com', password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 200 })
  })

  it('logs in by email sent as `identifier`', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByEmailTableTest' }).resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await handler(
      fakeEvent({ body: { identifier: USER.email, password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 200 })
  })

  it('logs in by username, whatever its casing', async () => {
    ddbMock
      .on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'alice' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await handler(
      fakeEvent({ body: { identifier: ' Alice ', password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 200 })
    expect(JSON.parse((result as { body: string }).body)).toMatchObject({ username: 'alice' })
  })

  it('answers an unknown username and a wrong password identically', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'nobody' } }).resolves({})
    ddbMock
      .on(GetCommand, { TableName: 'UsersByUsernameTableTest', Key: { username: 'alice' } })
      .resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const unknown = await handler(fakeEvent({ body: { identifier: 'nobody', password: 'hunter2' } }), {} as never, () => undefined)
    const wrong = await handler(fakeEvent({ body: { identifier: 'alice', password: 'wrong' } }), {} as never, () => undefined)

    expect(unknown).toMatchObject({ statusCode: 401 })
    expect(unknown).toEqual(wrong)
  })

  it('says what is wrong with a malformed email', async () => {
    const result = await handler(
      fakeEvent({ body: { identifier: 'not@valid', password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 400 })
    expect(JSON.parse((result as { body: string }).body)).toEqual({ error: 'enter a valid email' })
  })

  it('rejects an unknown email with 401', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByEmailTableTest' }).resolves({})

    const result = await handler(
      fakeEvent({ body: { email: 'nobody@example.com', password: 'hunter2' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('rejects a wrong password with 401', async () => {
    ddbMock.on(GetCommand, { TableName: 'UsersByEmailTableTest' }).resolves({ Item: { userId: USER.userId } })
    ddbMock.on(GetCommand, { TableName: 'UsersTableTest' }).resolves({ Item: USER })

    const result = await handler(
      fakeEvent({ body: { email: USER.email, password: 'wrong' } }),
      {} as never,
      () => undefined,
    )

    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('rejects a body with missing fields with 400', async () => {
    for (const body of [{}, { email: 'alice@example.com' }, { password: 'hunter2' }]) {
      const result = await handler(fakeEvent({ body }), {} as never, () => undefined)
      expect(result).toMatchObject({ statusCode: 400 })
    }
  })
})
