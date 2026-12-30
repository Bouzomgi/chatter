import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from '../../lib/dynamo.js'
import { fakeEvent } from '../../test/fakeEvent.js'
import { handler } from './register.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

describe('register handler', () => {
  it('creates a user and returns a session cookie', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})

    const result = await handler(
      fakeEvent({ body: { username: 'alice', email: 'alice@example.com', password: 'hunter2hunter2' } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 201 })
    const body = JSON.parse((result as { body: string }).body)
    expect(body).toMatchObject({ username: 'alice', email: 'alice@example.com' })
    expect(body.passwordHash).toBeUndefined()
    expect((result as { cookies: string[] }).cookies[0]).toMatch(/^__Host-token=/)
  })

  it('rejects a taken username or email with 409', async () => {
    ddbMock.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      })
    )

    const result = await handler(
      fakeEvent({ body: { username: 'alice', email: 'alice@example.com', password: 'hunter2hunter2' } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 409 })
  })

  it('stores the email trimmed and lowercased', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})

    const result = await handler(
      fakeEvent({ body: { username: 'alice', email: '  Alice@Example.COM ', password: 'hunter2hunter2' } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 201 })
    expect(JSON.parse((result as { body: string }).body).email).toBe('alice@example.com')
    const items = ddbMock.commandCalls(TransactWriteCommand)[0].args[0].input.TransactItems!
    expect(items[0].Put!.Item).toMatchObject({ email: 'alice@example.com' })
  })

  it('reserves the username case-insensitively but keeps its display casing', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})

    const result = await handler(
      fakeEvent({ body: { username: 'Alice', email: 'alice@example.com', password: 'hunter2hunter2' } }),
      {} as never,
      () => undefined
    )

    expect(JSON.parse((result as { body: string }).body).username).toBe('Alice')
    const items = ddbMock.commandCalls(TransactWriteCommand)[0].args[0].input.TransactItems!
    expect(items[1].Put!.Item).toMatchObject({ username: 'alice' })
    expect(items[2].Put!.Item).toMatchObject({ username: 'Alice' })
  })

  it('stores the keys that list users alphabetically, without returning them', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})

    const result = await handler(
      fakeEvent({ body: { username: 'Alice', email: 'alice@example.com', password: 'hunter2hunter2' } }),
      {} as never,
      () => undefined
    )

    const items = ddbMock.commandCalls(TransactWriteCommand)[0].args[0].input.TransactItems!
    expect(items[2].Put!.Item).toMatchObject({ listKey: 'USERS', usernameLower: 'alice' })
    const body = JSON.parse((result as { body: string }).body)
    expect(body.listKey).toBeUndefined()
    expect(body.usernameLower).toBeUndefined()
  })

  it('gives every new user one of the nine avatars', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})

    for (let i = 0; i < 20; i++) {
      await handler(
        fakeEvent({ body: { username: `user${i}`, email: `user${i}@example.com`, password: 'hunter2hunter2' } }),
        {} as never,
        () => undefined
      )
    }

    for (const call of ddbMock.commandCalls(TransactWriteCommand)) {
      const { avatarIndex } = call.args[0].input.TransactItems![2].Put!.Item as { avatarIndex: number }
      expect(Number.isInteger(avatarIndex)).toBe(true)
      expect(avatarIndex).toBeGreaterThanOrEqual(0)
      expect(avatarIndex).toBeLessThanOrEqual(8)
    }
  })

  it('trims the username', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})

    const result = await handler(
      fakeEvent({ body: { username: '  alice ', email: 'alice@example.com', password: 'hunter2hunter2' } }),
      {} as never,
      () => undefined
    )

    expect(JSON.parse((result as { body: string }).body).username).toBe('alice')
  })

  it.each([
    ['a short password', { password: 'short' }, 'at least 8'],
    ['a password over 72 bytes', { password: 'a'.repeat(73) }, 'at most 72 bytes'],
    ['a multibyte password over 72 bytes', { password: '€'.repeat(25) }, 'at most 72 bytes'],
    ['a short username', { username: 'ab' }, 'at least 3'],
    ['a long username', { username: 'a'.repeat(33) }, 'at most 32'],
    ['a username with spaces', { username: 'al ice' }, 'can only use'],
    ['a username with markup', { username: '<b>alice</b>' }, 'can only use'],
    ['a malformed email', { email: 'not-an-email' }, 'valid email'],
    ['a very long email', { email: `${'a'.repeat(250)}@x.com` }, 'too long'],
  ])('rejects %s with a specific 400', async (_name, override, message) => {
    const result = await handler(
      fakeEvent({
        body: { username: 'alice', email: 'alice@example.com', password: 'hunter2hunter2', ...override },
      }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 400 })
    expect(JSON.parse((result as { body: string }).body).error).toContain(message)
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0)
  })

  it('accepts a 72-byte password', async () => {
    ddbMock.on(TransactWriteCommand).resolves({})
    const result = await handler(
      fakeEvent({ body: { username: 'alice', email: 'alice@example.com', password: 'a'.repeat(72) } }),
      {} as never,
      () => undefined
    )
    expect(result).toMatchObject({ statusCode: 201 })
  })

  it('rejects an incomplete body with 400', async () => {
    const result = await handler(fakeEvent({ body: { username: 'alice' } }), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 400 })
  })

  it('does not swallow unexpected database errors as a 409', async () => {
    ddbMock.on(TransactWriteCommand).rejects(new Error('dynamo is down'))

    await expect(
      handler(
        fakeEvent({ body: { username: 'alice', email: 'alice@example.com', password: 'hunter2hunter2' } }),
        {} as never,
        () => undefined
      )
    ).rejects.toThrow('dynamo is down')
  })

  it('does not report a collision with another sign-up as a taken name', async () => {
    ddbMock.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        $metadata: {},
        message: 'cancelled',
        CancellationReasons: [{ Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'TransactionConflict' }],
      })
    )

    await expect(
      handler(
        fakeEvent({ body: { username: 'bob', email: 'bob@example.com', password: 'password-1' } }),
        {} as never,
        () => undefined
      )
    ).rejects.toThrow(TransactionCanceledException)
  })

  it('answers 429 once the day is out of sign-ups', async () => {
    ddbMock.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        $metadata: {},
        message: 'cancelled',
        CancellationReasons: [{ Code: 'None' }, { Code: 'None' }, { Code: 'None' }, { Code: 'ConditionalCheckFailed' }],
      })
    )

    const result = await handler(
      fakeEvent({ body: { username: 'bob', email: 'bob@example.com', password: 'password-1' } }),
      {} as never,
      () => undefined
    )

    expect(result).toMatchObject({ statusCode: 429 })
  })
})
