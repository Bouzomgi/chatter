import { afterEach, describe, expect, it, vi } from 'vitest'

// The REST API is served from the client's own origin (CloudFront forwards
// /api/*), so a login cookie is first-party. The default is what makes that
// so; the env var is only an override.
afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('config', () => {
  it('defaults the API to /api on the current origin', async () => {
    const { API_BASE_URL } = await import('./config.js')

    expect(API_BASE_URL).toBe('/api')
  })

  it('lets VITE_API_URL override the default', async () => {
    vi.stubEnv('VITE_API_URL', 'https://other.example.com')

    const { API_BASE_URL } = await import('./config.js')

    expect(API_BASE_URL).toBe('https://other.example.com')
  })

  it('treats an empty VITE_API_URL as unset', async () => {
    vi.stubEnv('VITE_API_URL', '')

    const { API_BASE_URL } = await import('./config.js')

    expect(API_BASE_URL).toBe('/api')
  })
})
