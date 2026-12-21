import { describe, expect, it } from 'vitest'
import { clearTokenCookie, issueToken, tokenCookie, verifyRequest, verifyToken } from './auth.js'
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
