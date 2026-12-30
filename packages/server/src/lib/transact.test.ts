import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'
import { transactWrite } from './transact.js'

const ddbMock = mockClient(ddb)

beforeEach(() => {
  ddbMock.reset()
})

const cancelled = (...codes: string[]) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  })

const write = () => transactWrite({ TransactItems: [] })

describe('transactWrite', () => {
  it('tries again after colliding with another transaction', async () => {
    ddbMock.on(TransactWriteCommand).rejectsOnce(cancelled('None', 'TransactionConflict')).resolves({})

    await write()

    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(2)
  })

  it('gives up if it keeps colliding', async () => {
    ddbMock.on(TransactWriteCommand).rejects(cancelled('TransactionConflict'))

    await expect(write()).rejects.toThrow(TransactionCanceledException)

    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(5)
  })

  it('does not retry a failed condition', async () => {
    ddbMock.on(TransactWriteCommand).rejects(cancelled('ConditionalCheckFailed', 'TransactionConflict'))

    await expect(write()).rejects.toThrow(TransactionCanceledException)

    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(1)
  })
})
