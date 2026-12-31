import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { mockClient } from 'aws-sdk-client-mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ddb } from './dynamo.js'
import { countMessage } from './messageLimit.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:30Z') })
})
afterEach(() => vi.useRealTimers())

describe('countMessage', () => {
  it('counts against a row for this user and minute that expires afterwards', async () => {
    ddbMock.on(UpdateCommand).resolves({})

    expect(await countMessage('user-1')).toBe(true)

    const minute = Date.parse('2026-01-01T00:00:00Z') / 60_000
    expect(ddbMock.commandCalls(UpdateCommand)[0].args[0].input).toMatchObject({
      TableName: 'MessageCountsTableTest',
      Key: { userMinute: `user-1#${minute}` },
      ExpressionAttributeValues: { ':max': 60, ':expiresAt': (minute + 2) * 60 },
    })
  })

  it('refuses once the minute is used up', async () => {
    ddbMock.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ $metadata: {}, message: 'full' }))

    expect(await countMessage('user-1')).toBe(false)
  })

  it('also counts against the day, and refuses once that is used up', async () => {
    ddbMock
      .on(UpdateCommand)
      .resolvesOnce({})
      .rejects(new ConditionalCheckFailedException({ $metadata: {}, message: 'full' }))

    expect(await countMessage('user-1')).toBe(false)

    const day = Date.parse('2026-01-01T00:00:00Z') / 86_400_000
    expect(ddbMock.commandCalls(UpdateCommand)[1].args[0].input).toMatchObject({
      Key: { userMinute: `user-1#day#${day}` },
      ExpressionAttributeValues: { ':max': 2000, ':expiresAt': (day + 2) * 86_400 },
    })
  })

  it('passes on any other error', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('boom'))

    await expect(countMessage('user-1')).rejects.toThrow('boom')
  })
})
