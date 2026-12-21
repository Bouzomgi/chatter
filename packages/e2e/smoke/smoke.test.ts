import { describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { API_URL, CLIENT_ORIGIN, CLIENT_URL, WS_URL } from './env.js'

// Read-only checks against a real deployed environment: nothing here creates
// or modifies data, so it's safe to run against prod as well as staging.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Right after a deploy, CloudFront may still be serving the previous (or, on
// a fresh bucket, no) build until its cache invalidation lands. The deploy
// role can create invalidations but not read them, so instead of waiting on
// one, retry briefly.
async function fetchEventually(url: string, accept: (res: Response) => boolean, timeoutMs = 150_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = await fetch(url)
    if (accept(res) || Date.now() > deadline) return res
    await sleep(5_000)
  }
}

describe('API', () => {
  it('reports healthy', async () => {
    const res = await fetch(`${API_URL}/health`)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })

  it.each(['/auth/me', '/auth/ws-ticket', '/conversations', '/users'])('rejects an unauthenticated GET %s', async (path) => {
    const res = await fetch(`${API_URL}${path}`)

    expect(res.status).toBe(401)
  })

  it("allows CORS preflights from the client's own origin, with credentials", async () => {
    const res = await fetch(`${API_URL}/auth/me`, {
      method: 'OPTIONS',
      headers: { Origin: CLIENT_ORIGIN, 'Access-Control-Request-Method': 'GET' },
    })

    expect(res.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN)
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
  })

  it('does not allow CORS preflights from other origins', async () => {
    const res = await fetch(`${API_URL}/auth/me`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://not-the-client.example.com', 'Access-Control-Request-Method': 'GET' },
    })

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('client', () => {
  const isHtml = (res: Response) => res.ok && (res.headers.get('content-type') ?? '').includes('text/html')

  it('serves the app shell', async () => {
    const res = await fetchEventually(`${CLIENT_URL}/`, isHtml)

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('id="root"')
  })

  it('falls back to the app shell on client-side routes', async () => {
    const res = await fetchEventually(`${CLIENT_URL}/settings`, isHtml)

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('id="root"')
  })
})

describe('WebSocket', () => {
  it('refuses the handshake with a 401 for an invalid token', async () => {
    const outcome = await new Promise<string>((resolve) => {
      const ws = new WebSocket(`${WS_URL}?token=not-a-real-token`)
      ws.on('open', () => {
        ws.close()
        resolve('opened')
      })
      // The $connect route returns 401, which API Gateway turns into a
      // refused HTTP handshake. Require that specific answer: a bare
      // connection error (wrong host, DNS failure, timeout) must not pass.
      ws.on('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`))
      ws.on('error', (err) => resolve(`error: ${err.message}`))
    })

    expect(outcome).toBe('http 401')
  })
})
