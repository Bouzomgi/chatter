import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handler } from './healthCheck.js'

const fetchMock = vi.fn()
const ok = { ok: true, status: 200 }

beforeEach(() => {
  vi.stubEnv('SITE_URL', 'https://site.test')
  fetchMock.mockReset().mockResolvedValue(ok)
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('healthCheck', () => {
  it('requests the site and the API', async () => {
    await handler()

    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://site.test/',
      'https://site.test/api/health',
    ])
  })

  it('passes when a second attempt succeeds', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connection reset'))

    await expect(handler()).resolves.toBeUndefined()
  })

  it('fails, naming the URL, when one keeps answering an error', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/health') ? { ok: false, status: 503 } : ok))

    await expect(handler()).rejects.toThrow('https://site.test/api/health: answered 503')
  })
})
