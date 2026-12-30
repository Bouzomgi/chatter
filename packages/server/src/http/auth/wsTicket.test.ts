import { beforeEach, describe, expect, it } from 'vitest'
import { issueToken, verifyToken, verifyWsTicket } from '../../lib/auth.js'
import { fakeEvent } from '../../test/fakeEvent.js'
import { handler } from './wsTicket.js'

describe('wsTicket handler', () => {
  beforeEach(() => {
    process.env.WS_URL = 'wss://abc123.execute-api.us-east-1.amazonaws.com/prod'
  })

  it('returns 401 with no session', async () => {
    const result = await handler(fakeEvent(), {} as never, () => undefined)
    expect(result).toMatchObject({ statusCode: 401 })
  })

  it('returns a short-lived token for the caller', async () => {
    const token = issueToken('user-1')
    const result = await handler(fakeEvent({ cookies: [`__Host-token=${token}`] }), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    const body = JSON.parse((result as { body: string }).body)
    expect(verifyWsTicket(body.token)).toMatchObject({ userId: 'user-1' })
    // A ticket is not a session: REST routes must not accept it.
    expect(verifyToken(body.token)).toBeNull()
  })

  it('tells the client which WebSocket URL to connect to', async () => {
    const token = issueToken('user-1')
    const result = await handler(fakeEvent({ cookies: [`__Host-token=${token}`] }), {} as never, () => undefined)

    expect(JSON.parse((result as { body: string }).body).url).toBe(
      'wss://abc123.execute-api.us-east-1.amazonaws.com/prod'
    )
  })
})
