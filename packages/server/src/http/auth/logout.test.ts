import { describe, expect, it } from 'vitest'
import { handler } from './logout.js'

describe('logout handler', () => {
  it('clears the session cookie', async () => {
    const result = await handler(fakeGatewayEvent(), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 200 })
    expect((result as { cookies: string[] }).cookies[0]).toMatch(/^__Host-token=;/)
  })

  // What a form on another site can send.
  it.each(['text/plain', 'application/x-www-form-urlencoded', ''])('refuses a %j body with 415', async (type) => {
    const result = await handler(fakeGatewayEvent(type), {} as never, () => undefined)

    expect(result).toMatchObject({ statusCode: 415 })
  })
})

function fakeGatewayEvent(type: string | undefined = 'application/json') {
  return { headers: type ? { 'content-type': type } : {} } as never
}
