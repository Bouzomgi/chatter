import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'
import { getLiveConversationIds, recordMessage } from './participants.js'

const ddbMock = mockClient(ddb)

const MESSAGE = {
  conversationId: 'convo-1',
  id: 'm1',
  senderId: 'user-1',
  body: 'hello',
  createdAt: '2026-01-01T00:00:10.000Z',
  cursor: '2026-01-01T00:00:10.000Z#m1',
}

beforeEach(() => {
  ddbMock.reset()
  ddbMock.on(QueryCommand).resolves({
    Items: [
      { conversationId: 'convo-1', userId: 'user-1', seen: true },
      { conversationId: 'convo-1', userId: 'user-2', seen: true },
    ],
  })
  ddbMock.on(UpdateCommand).resolves({})
})

describe('recordMessage', () => {
  it('copies the message and its time onto every participant row', async () => {
    await recordMessage(MESSAGE)

    const updates = ddbMock.commandCalls(UpdateCommand).map((c) => c.args[0].input)
    expect(updates.map((u) => u.Key)).toEqual([
      { conversationId: 'convo-1', userId: 'user-1' },
      { conversationId: 'convo-1', userId: 'user-2' },
    ])
    for (const u of updates) {
      expect(u.ExpressionAttributeValues).toMatchObject({ ':at': MESSAGE.createdAt, ':message': MESSAGE })
    }
  })

  it('stores only the start of a long message, without splitting an emoji', async () => {
    await recordMessage({ ...MESSAGE, body: '😀'.repeat(4000) })

    for (const c of ddbMock.commandCalls(UpdateCommand)) {
      expect(c.args[0].input.ExpressionAttributeValues![':message'].body).toBe('😀'.repeat(200))
    }
  })

  it('reads the participants consistently, so a new conversation is complete', async () => {
    await recordMessage(MESSAGE)

    expect(ddbMock.commandCalls(QueryCommand)[0].args[0].input.ConsistentRead).toBe(true)
  })

  it('marks everyone but the sender unread', async () => {
    await recordMessage(MESSAGE)

    const [sender, other] = ddbMock.commandCalls(UpdateCommand).map((c) => c.args[0].input)
    expect(sender.UpdateExpression).not.toContain('seen')
    expect(sender.ExpressionAttributeValues).not.toHaveProperty(':seen')
    expect(other.UpdateExpression).toContain('seen = :seen')
    expect(other.ExpressionAttributeValues).toMatchObject({ ':seen': false })
  })

  it('only overwrites a message that is not newer', async () => {
    await recordMessage(MESSAGE)

    for (const c of ddbMock.commandCalls(UpdateCommand)) {
      expect(c.args[0].input.ConditionExpression).toBe('attribute_not_exists(lastActivityAt) OR lastActivityAt <= :at')
    }
  })

  it('ignores a row that already holds a newer message', async () => {
    ddbMock
      .on(UpdateCommand)
      .rejectsOnce(new ConditionalCheckFailedException({ message: 'newer', $metadata: {} }))
      .resolves({})

    await expect(recordMessage(MESSAGE)).resolves.toBeUndefined()
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(2)
  })

  it('still fails on any other error', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'))

    await expect(recordMessage(MESSAGE)).rejects.toThrow('throttled')
  })
})

describe('getLiveConversationIds', () => {
  const rows = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, i) => ({ conversationId: `${prefix}-${i}` }))

  it('returns every conversation up to the ceiling', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: rows(500, 'all') })

    expect(await getLiveConversationIds('user-1')).toHaveLength(500)
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(1)
  })

  it('past it, returns the most recently active', async () => {
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({ Items: rows(501, 'all') })
      .resolves({ Items: rows(500, 'recent') })

    const ids = await getLiveConversationIds('user-1')

    expect(ids).toHaveLength(500)
    expect(ids[0]).toBe('recent-0')
    expect(ddbMock.commandCalls(QueryCommand)[1].args[0].input).toMatchObject({
      IndexName: 'ByActivityIndex',
      ScanIndexForward: false,
      Limit: 500,
    })
  })
})
