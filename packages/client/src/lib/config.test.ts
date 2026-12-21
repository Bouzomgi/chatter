import { afterEach, describe, expect, it, vi } from 'vitest'

// The API and WebSocket are served from the client's own origin (CloudFront
// forwards /api/* and /ws), so a login cookie is first-party. These defaults
// are what make that so; the env vars are only overrides.
afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('config', () => {
  it('defaults the API to /api on the current origin', async () => {
    const { API_BASE_URL } = await import('./config.js')

    expect(API_BASE_URL).toBe('/api')
  })

  it('defaults the WebSocket to /ws on the current origin, matching its scheme', async () => {
    const { WS_BASE_URL } = await import('./config.js')

    expect(WS_BASE_URL).toBe(`ws://${window.location.host}/ws`)
  })

  it('lets VITE_API_URL and VITE_WS_URL override the defaults', async () => {
    vi.stubEnv('VITE_API_URL', 'https://other.example.com')
    vi.stubEnv('VITE_WS_URL', 'wss://other.example.com/prod')

    const { API_BASE_URL, WS_BASE_URL } = await import('./config.js')

    expect(API_BASE_URL).toBe('https://other.example.com')
    expect(WS_BASE_URL).toBe('wss://other.example.com/prod')
  })

  it('treats empty override variables as unset', async () => {
    vi.stubEnv('VITE_API_URL', '')
    vi.stubEnv('VITE_WS_URL', '')

    const { API_BASE_URL } = await import('./config.js')

    expect(API_BASE_URL).toBe('/api')
  })
})
