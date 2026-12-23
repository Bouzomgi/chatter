import { beforeEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  QueryCommand,
  ScanCommand,
} from '@aws-sdk/lib-dynamodb'
import { cleanupE2eUsers, isE2eUser, type Tables } from './cleanupE2eUsers.js'

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}))
const ddbMock = mockClient(client)

const T: Tables = {
  users: 'users',
  usersByEmail: 'byEmail',
  usersByUsername: 'byUsername',
  participants: 'participants',
  conversations: 'conversations',
  conversationsByKey: 'byKey',
  messages: 'messages',
}

const a = { userId: 'ua', username: 'e2e-a-1', email: 'e2e-a-1@example.com' }
const b = { userId: 'ub', username: 'e2e-b-1', email: 'e2e-b-1@example.com' }
const c = { userId: 'uc', username: 'e2e-c-1', email: 'e2e-c-1@example.com' }
const d = { userId: 'ud', username: 'e2e-d-1', email: 'e2e-d-1@example.com' }
const real = { userId: 'ur', username: 'demo', email: 'demo@example.com' }

function setup(
  members: Record<string, string[]>,
  userConversations: Record<string, string[]>,
  accounts: object[] = [a, b, real],
) {
  ddbMock.on(ScanCommand).resolves({ Items: accounts })
  ddbMock.on(QueryCommand).callsFake((input) => {
    if (input.IndexName === 'ByUserIndex') {
      return {
        Items: (userConversations[input.ExpressionAttributeValues[':u']] ?? []).map((conversationId) => ({
          conversationId,
        })),
      }
    }
    if (input.TableName === 'participants') {
      return { Items: members[input.ExpressionAttributeValues[':c']].map((userId) => ({ userId })) }
    }
    return { Items: [{ conversationId: input.ExpressionAttributeValues[':c'], sortKey: 'm1' }] }
  })
  ddbMock.on(BatchWriteCommand).resolves({})
  ddbMock.on(DeleteCommand).resolves({})
}

const deletes = (table: string) =>
  ddbMock
    .commandCalls(DeleteCommand)
    .filter((c) => c.args[0].input.TableName === table)
    .map((c) => c.args[0].input.Key)

beforeEach(() => ddbMock.reset())

describe('isE2eUser', () => {
  it('needs the e2e- username AND an e2e- @example.com email', () => {
    expect(isE2eUser(a)).toBe(true)
    expect(isE2eUser(real)).toBe(false)
    expect(isE2eUser({ username: 'e2e-x', email: 'x@gmail.com' })).toBe(false)
    expect(isE2eUser({ username: 'bob', email: 'e2e-bob@example.com' })).toBe(false)
  })
})

describe('cleanupE2eUsers', () => {
  it('deletes e2e users, their conversations, messages and lookup rows, but never other accounts', async () => {
    setup({ c1: ['ua', 'ub'] }, { ua: ['c1'], ub: ['c1'] })

    const result = await cleanupE2eUsers(client, T, { dryRun: false })

    expect(result).toEqual({ users: 2, conversations: 1, messages: 1, skippedUsers: [] })
    expect(deletes('users')).toEqual([{ userId: 'ua' }, { userId: 'ub' }])
    expect(deletes('byEmail')).toEqual([{ email: a.email }, { email: b.email }])
    expect(deletes('byUsername')).toEqual([{ username: 'e2e-a-1' }, { username: 'e2e-b-1' }])
    expect(deletes('conversations')).toEqual([{ conversationId: 'c1' }])
    expect(deletes('byKey')).toEqual([{ participantSetKey: 'ua#ub' }])
    expect(deletes('users')).not.toContainEqual({ userId: 'ur' })
  })

  it('deletes nothing in a dry run, but reports what it would', async () => {
    setup({ c1: ['ua', 'ub'] }, { ua: ['c1'], ub: ['c1'] })

    const result = await cleanupE2eUsers(client, T, { dryRun: true })

    expect(result).toMatchObject({ users: 2, conversations: 1, messages: 1 })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0)
    expect(ddbMock.commandCalls(BatchWriteCommand)).toHaveLength(0)
  })

  it('leaves alone e2e users tied to a real account, including through other e2e users', async () => {
    // ua talks to a real account (c1) and to ub (c2), so both stay. uc and ud
    // only talk to each other (c3), so they go.
    setup(
      { c1: ['ua', 'ur'], c2: ['ua', 'ub'], c3: ['uc', 'ud'] },
      { ua: ['c1', 'c2'], ub: ['c2'], uc: ['c3'], ud: ['c3'] },
      [a, b, c, d, real],
    )

    const result = await cleanupE2eUsers(client, T, { dryRun: false })

    expect(result.skippedUsers).toEqual(['e2e-a-1', 'e2e-b-1'])
    expect(deletes('users')).toEqual([{ userId: 'uc' }, { userId: 'ud' }])
    expect(deletes('conversations')).toEqual([{ conversationId: 'c3' }])
  })

  it('does nothing when there are no e2e users', async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [real] })

    expect(await cleanupE2eUsers(client, T, { dryRun: false })).toEqual({
      users: 0,
      conversations: 0,
      messages: 0,
      skippedUsers: [],
    })
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0)
  })
})
