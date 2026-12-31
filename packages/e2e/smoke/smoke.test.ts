import { describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { ACCESS_KEY, API_URL, CLIENT_URL, HTTP_API_URL, WS_URL } from './env.js'

// Read-only checks against a real deployed environment: nothing here creates
// or modifies data, so it's safe to run against prod as well as staging.

const auth: Record<string, string> = ACCESS_KEY
  ? { authorization: `Basic ${Buffer.from(`staging:${ACCESS_KEY}`).toString('base64')}` }
  : {}
const get = (url: string | URL) => fetch(url, { headers: auth })

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Right after a deploy CloudFront may still serve the previous (or no) build
// until its invalidation lands. The deploy role can't read invalidations, so retry.
async function fetchEventually(
  url: string,
  accept: (res: Response) => boolean,
  timeoutMs = 150_000
): Promise<Response> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = await get(url)
    if (accept(res) || Date.now() > deadline) return res
    await sleep(5_000)
  }
}

describe('security headers', () => {
  it.each([
    ['the client', () => `${CLIENT_URL}/`],
    ['the API', () => `${API_URL}/health`],
  ])('are set on %s', async (_name, url) => {
    const res = await get(url())

    expect(res.headers.get('strict-transport-security')).toMatch(/max-age=\d+/)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  })
})

// Set by the deploy for non-prod stages, to prove the site isn't a stale
// CloudFront copy. Skipped when unset (prod carries no commit).
const EXPECTED_COMMIT = process.env.EXPECTED_COMMIT

describe.skipIf(!EXPECTED_COMMIT)('deployed commit', () => {
  it('is the one embedded in the live client bundle', async () => {
    const deadline = Date.now() + 150_000
    let found = false
    while (!found) {
      const html = await (await get(`${CLIENT_URL}/`)).text()
      const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1])
      for (const src of scripts) {
        const js = await (await get(new URL(src, `${CLIENT_URL}/`))).text()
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
    const csp = (await get(`${CLIENT_URL}/`)).headers.get('content-security-policy') ?? ''

    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain(`connect-src 'self' wss://${new URL(WS_URL).host};`)
  })
})

describe('API', () => {
  it('reports healthy', async () => {
    const res = await get(`${API_URL}/health`)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })

  it.each(['/auth/me', '/auth/ws-ticket', '/conversations', '/users'])(
    'rejects an unauthenticated GET %s',
    async (path) => {
      const res = await get(`${API_URL}${path}`)

      expect(res.status).toBe(401)
    }
  )

  // /api/* routing must stay same-origin so the login cookie is first-party.
  it('is served from the same origin as the client', () => {
    expect(new URL(API_URL).origin).toBe(new URL(CLIENT_URL).origin)
  })

  it('returns API errors as errors, not as the client app shell', async () => {
    // A distribution-wide "404 -> index.html" rule would turn this into a 200.
    const res = await get(`${API_URL}/no-such-route`)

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
      // $connect's 401 becomes a refused handshake. Require that: a bare
      // connection error (wrong host, DNS, timeout) must not pass.
      ws.on('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`))
      ws.on('error', (err) => resolve(`error: ${err.message}`))
    })

    expect(outcome).toBe('http 401')
  })
})

describe.skipIf(!ACCESS_KEY)('staging lock', () => {
  it.each([
    ['the site', () => `${CLIENT_URL}/`],
    ['the API through CloudFront', () => `${API_URL}/health`],
    ['the API directly', () => `${HTTP_API_URL}/health`],
  ])('refuses %s without the key', async (_name, url) => {
    expect([401, 403]).toContain((await fetch(url())).status)
  })
})
