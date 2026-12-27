import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'
import { clearLoginAttempts, recordLoginAttempt } from './loginAttempts.js'

const ddbMock = mockClient(ddb)
const conditionFailed = () => new ConditionalCheckFailedException({ message: 'no', $metadata: {} })

beforeEach(() => {
  ddbMock.reset()
})

describe('recordLoginAttempt', () => {
  it('counts against the lowercased username while under the limit', async () => {
    ddbMock.on(UpdateCommand).resolves({})

    expect(await recordLoginAttempt('Alice')).toBe(true)

    const [update] = ddbMock.commandCalls(UpdateCommand)
    expect(update.args[0].input).toMatchObject({
      TableName: 'LoginAttemptsTableTest',
      Key: { username: 'alice' },
      ExpressionAttributeValues: { ':max': 10 },
    })
  })

  it('starts a new count when there is none or it has expired', async () => {
    ddbMock.on(UpdateCommand).rejects(conditionFailed())
    ddbMock.on(PutCommand).resolves({})

    expect(await recordLoginAttempt('alice')).toBe(true)

    const [put] = ddbMock.commandCalls(PutCommand)
    expect(put.args[0].input.Item).toMatchObject({ username: 'alice', attempts: 1 })
  })

  it('refuses once the limit is reached and the count has not expired', async () => {
    ddbMock.on(UpdateCommand).rejects(conditionFailed())
    ddbMock.on(PutCommand).rejects(conditionFailed())

    expect(await recordLoginAttempt('alice')).toBe(false)
  })

  it('counts an attempt that raced another to create the row', async () => {
    ddbMock.on(UpdateCommand).rejectsOnce(conditionFailed()).resolves({})
    ddbMock.on(PutCommand).rejects(conditionFailed())

    expect(await recordLoginAttempt('alice')).toBe(true)
  })

  it('passes on other errors, so a failure does not open the door', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'))

    await expect(recordLoginAttempt('alice')).rejects.toThrow('throttled')
  })
})

describe('clearLoginAttempts', () => {
  it('deletes the count', async () => {
    ddbMock.on(DeleteCommand).resolves({})

    await clearLoginAttempts('Alice')

    expect(ddbMock.commandCalls(DeleteCommand)[0].args[0].input.Key).toEqual({ username: 'alice' })
  })
})
