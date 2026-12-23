import { describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { API_URL, CLIENT_URL, WS_URL } from './env.js'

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

describe('security headers', () => {
  it.each([
    ['the client', () => `${CLIENT_URL}/`],
    ['the API', () => `${API_URL}/health`],
  ])('are set on %s', async (_name, url) => {
    const res = await fetch(url())

    expect(res.headers.get('strict-transport-security')).toMatch(/max-age=\d+/)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  })
})

// Set by the deploy for non-prod stages. Proves the live site is the build
// just deployed (not a stale CloudFront copy). Skipped when unset (prod,
// which deliberately carries no commit).
const EXPECTED_COMMIT = process.env.EXPECTED_COMMIT

describe.skipIf(!EXPECTED_COMMIT)('deployed commit', () => {
  it('is the one embedded in the live client bundle', async () => {
    const deadline = Date.now() + 150_000
    let found = false
    while (!found) {
      const html = await (await fetch(`${CLIENT_URL}/`)).text()
      const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1])
      for (const src of scripts) {
        const js = await (await fetch(new URL(src, `${CLIENT_URL}/`))).text()
        if (js.includes(EXPECTED_COMMIT!)) found = true
      }
      if (found || Date.now() > deadline) break
      await sleep(5_000)
    }
    expect(found).toBe(true)
  }, 180_000)
})

describe('content security policy', () => {
  it('is set on the client, allowing only its own scripts and the WebSocket API', async () => {
    const csp = (await fetch(`${CLIENT_URL}/`)).headers.get('content-security-policy') ?? ''

    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toMatch(/connect-src 'self' wss:\/\/\*\.execute-api\./)
  })
})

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

  // The REST API is reached through the client's own origin (CloudFront
  // routes /api/* to API Gateway), so a login cookie is first-party. This
  // guards the routing, which is easy to get subtly wrong.
  it('is served from the same origin as the client', () => {
    expect(new URL(API_URL).origin).toBe(new URL(CLIENT_URL).origin)
  })

  it('returns API errors as errors, not as the client app shell', async () => {
    // A distribution-wide "404 -> index.html" rule would turn this into a 200.
    const res = await fetch(`${API_URL}/no-such-route`)

    expect(res.status).toBe(404)
    expect(res.headers.get('content-type') ?? '').not.toContain('text/html')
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
