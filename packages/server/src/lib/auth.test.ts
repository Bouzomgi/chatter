import jwt from 'jsonwebtoken'
import { describe, expect, it } from 'vitest'
import { clearTokenCookie, issueToken, issueWsTicket, verifyWsTicket, tokenCookie, verifyRequest, verifyToken } from './auth.js'
import { fakeEvent } from '../test/fakeEvent.js'

describe('verifyRequest (session cookie parsing)', () => {
  it('finds the token among other cookies', () => {
    const token = issueToken('user-1')
    const event = fakeEvent({ cookies: ['theme=dark', `token=${token}`, 'other=1'] })

    expect(verifyRequest(event)).toMatchObject({ userId: 'user-1' })
  })

  it('returns null when there is no token cookie', () => {
    expect(verifyRequest(fakeEvent({ cookies: ['theme=dark'] }))).toBeNull()
    expect(verifyRequest(fakeEvent({ cookies: [] }))).toBeNull()
    expect(verifyRequest(fakeEvent())).toBeNull()
  })

  it('returns null for an empty token', () => {
    expect(verifyRequest(fakeEvent({ cookies: ['token='] }))).toBeNull()
  })

  it('returns null for a tampered or expired token', () => {
    const token = issueToken('user-1')
    expect(verifyRequest(fakeEvent({ cookies: [`token=${token}x`] }))).toBeNull()
    expect(verifyToken(issueToken('user-1', '-1s'))).toBeNull()
  })
})

describe('token algorithm', () => {
  const secret = process.env.JWT_SECRET!

  it('signs with HS256', () => {
    const header = JSON.parse(Buffer.from(issueToken('user-1').split('.')[0], 'base64url').toString())
    expect(header.alg).toBe('HS256')
  })

  it.each(['HS384', 'HS512'] as const)('rejects a token signed with %s, even with the right secret', (algorithm) => {
    const token = jwt.sign({ userId: 'user-1' }, secret, { algorithm })

    expect(verifyToken(token)).toBeNull()
  })

  it('rejects an unsigned (alg: none) token', () => {
    const encode = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
    const token = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ userId: 'user-1' })}.`

    expect(verifyToken(token)).toBeNull()
    expect(verifyWsTicket(token)).toBeNull()
  })

  it('rejects a ticket signed with another algorithm', () => {
    const token = jwt.sign({ userId: 'user-1' }, secret, { algorithm: 'HS512', audience: 'ws' })

    expect(verifyWsTicket(token)).toBeNull()
  })
})

describe('WebSocket tickets', () => {
  it('verify as tickets, and carry the user', () => {
    expect(verifyWsTicket(issueWsTicket('user-1'))).toMatchObject({ userId: 'user-1' })
  })

  it('are rejected as session tokens, including through the cookie path', () => {
    const ticket = issueWsTicket('user-1')

    expect(verifyToken(ticket)).toBeNull()
    expect(verifyRequest(fakeEvent({ cookies: [`token=${ticket}`] }))).toBeNull()
  })

  it('cannot be forged from a session token', () => {
    expect(verifyWsTicket(issueToken('user-1'))).toBeNull()
  })

  it('reject empty, tampered and expired input', () => {
    expect(verifyWsTicket(null)).toBeNull()
    expect(verifyWsTicket(`${issueWsTicket('user-1')}x`)).toBeNull()
    expect(verifyWsTicket(issueWsTicket('user-1', '-1s'))).toBeNull()
  })
})

describe('session cookies', () => {
  it('are HttpOnly, Secure and SameSite=Strict', () => {
    const cookie = tokenCookie('abc')
    expect(cookie).toMatch(/^token=abc;/)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Path=/')
  })

  it('are cleared with an immediate expiry and the same attributes', () => {
    const cookie = clearTokenCookie()
    expect(cookie).toMatch(/^token=;/)
    expect(cookie).toContain('Max-Age=0')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('SameSite=Strict')
  })
})

describe('with a bad JWT secret', () => {
  // A missing secret must be a loud error, not "invalid token": swallowing it
  // would make a broken deploy look like every user being logged out.
  function withSecret<T>(secret: string | undefined, fn: () => T): T {
    const original = process.env.JWT_SECRET
    if (secret === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = secret
    try {
      return fn()
    } finally {
      process.env.JWT_SECRET = original
    }
  }

  it('refuses to issue a token', () => {
    expect(() => withSecret(undefined, () => issueToken('user-1'))).toThrow(/not set/)
    expect(() => withSecret('short', () => issueToken('user-1'))).toThrow(/too short/)
  })

  it('throws, instead of returning null, when verifying', () => {
    const token = issueToken('user-1')
    expect(() => withSecret(undefined, () => verifyToken(token))).toThrow(/not set/)
    expect(() => withSecret('short', () => verifyRequest(fakeEvent({ cookies: [`token=${token}`] })))).toThrow(/too short/)
  })

  it('still returns null for a bad token when the secret is fine', () => {
    expect(verifyToken('not-a-token')).toBeNull()
  })
})
