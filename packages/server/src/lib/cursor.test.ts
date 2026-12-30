import { describe, expect, it } from 'vitest'
import { decodeCursor, encodeCursor } from './cursor.js'

const KEY = { userId: 'u1', listKey: 'USERS', usernameLower: 'alice' }
const ATTRS = ['userId', 'listKey', 'usernameLower']
const raw = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

describe('cursor', () => {
  it('round-trips a key', () => {
    expect(decodeCursor(encodeCursor(KEY)!, ATTRS)).toEqual(KEY)
  })

  it('is null when there is no next page', () => {
    expect(encodeCursor(undefined)).toBeNull()
  })

  it('rejects anything that is not exactly the expected string attributes', () => {
    expect(decodeCursor('not-base64-json!', ATTRS)).toBeNull()
    expect(decodeCursor(raw('text'), ATTRS)).toBeNull()
    expect(decodeCursor(raw(null), ATTRS)).toBeNull()
    expect(decodeCursor(raw([KEY]), ATTRS)).toBeNull()
    expect(decodeCursor(raw({ userId: 'u1' }), ATTRS)).toBeNull()
    expect(decodeCursor(raw({ ...KEY, extra: 'x' }), ATTRS)).toBeNull()
    expect(decodeCursor(raw({ ...KEY, userId: 5 }), ATTRS)).toBeNull()
  })
})

describe('cursor attribute bounds', () => {
  it.each(['', 'x'.repeat(257)])('rejects a value of length %#', (value) => {
    expect(decodeCursor(encodeCursor({ userId: value })!, ['userId'])).toBeNull()
  })
})
