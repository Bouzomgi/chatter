import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { BatchGetCommand, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb'
import { batchGetAll, ddb, forEachLimited, queryAll, scanAll } from './dynamo.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

describe('queryAll', () => {
  it('follows LastEvaluatedKey until the last page', async () => {
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({ Items: [{ id: 'a' }], LastEvaluatedKey: { id: 'a' } })
      .resolvesOnce({ Items: [{ id: 'b' }], LastEvaluatedKey: { id: 'b' } })
      .resolvesOnce({ Items: [{ id: 'c' }] })

    expect(await queryAll({ TableName: 'T' })).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }])

    const calls = ddbMock.commandCalls(QueryCommand)
    expect(calls.map((c) => c.args[0].input.ExclusiveStartKey)).toEqual([undefined, { id: 'a' }, { id: 'b' }])
  })

  it('returns an empty list when there are no items', async () => {
    ddbMock.on(QueryCommand).resolves({})
    expect(await queryAll({ TableName: 'T' })).toEqual([])
  })
})

describe('scanAll', () => {
  it('follows LastEvaluatedKey until the last page', async () => {
    ddbMock
      .on(ScanCommand)
      .resolvesOnce({ Items: [{ id: 'a' }], LastEvaluatedKey: { id: 'a' } })
      .resolvesOnce({ Items: [{ id: 'b' }] })

    expect(await scanAll({ TableName: 'T' })).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(ddbMock.commandCalls(ScanCommand)[1].args[0].input.ExclusiveStartKey).toEqual({ id: 'a' })
  })
})

describe('batchGetAll', () => {
  const keys = (n: number) => Array.from({ length: n }, (_, i) => ({ userId: `u${i}` }))

  it('splits more than 100 keys into separate requests', async () => {
    ddbMock.on(BatchGetCommand).resolves({ Responses: { T: [] } })

    await batchGetAll('T', keys(250))

    const sizes = ddbMock.commandCalls(BatchGetCommand).map((c) => c.args[0].input.RequestItems!.T.Keys!.length)
    expect(sizes).toEqual([100, 100, 50])
  })

  it('retries keys that come back unprocessed', async () => {
    ddbMock
      .on(BatchGetCommand)
      .resolvesOnce({ Responses: { T: [{ userId: 'u0' }] }, UnprocessedKeys: { T: { Keys: [{ userId: 'u1' }] } } })
      .resolvesOnce({ Responses: { T: [{ userId: 'u1' }] } })

    expect(await batchGetAll('T', keys(2))).toEqual([{ userId: 'u0' }, { userId: 'u1' }])
    expect(ddbMock.commandCalls(BatchGetCommand)[1].args[0].input.RequestItems!.T.Keys).toEqual([{ userId: 'u1' }])
  })

  it('gives up with an error if keys stay unprocessed', async () => {
    ddbMock.on(BatchGetCommand).resolves({ UnprocessedKeys: { T: { Keys: [{ userId: 'u0' }] } } })

    await expect(batchGetAll('T', keys(1))).rejects.toThrow('left keys unprocessed')
    expect(ddbMock.commandCalls(BatchGetCommand)).toHaveLength(5)
  })

  it('makes no request for no keys', async () => {
    expect(await batchGetAll('T', [])).toEqual([])
    expect(ddbMock.commandCalls(BatchGetCommand)).toHaveLength(0)
  })
})

describe('forEachLimited', () => {
  it('runs every item, never more than the limit at once', async () => {
    let inFlight = 0
    let peak = 0
    const done: number[] = []

    await forEachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      done.push(n)
    })

    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(peak).toBe(3)
  })

  it('does nothing for an empty list', async () => {
    const fn = vi.fn()
    await forEachLimited([], 3, fn)
    expect(fn).not.toHaveBeenCalled()
  })
})
