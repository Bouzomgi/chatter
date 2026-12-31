import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchWithRetry } from './fetchWithRetry.js'

const fetchMock = vi.fn()
const respond = (status: number) => ({ status })

beforeEach(() => {
  vi.useFakeTimers()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function run(method?: string) {
  const result = fetchWithRetry('/api/x', { method })
  await vi.runAllTimersAsync()
  return (await result).status
}

describe('fetchWithRetry', () => {
  it.each([undefined, 'PUT', 'PATCH'])('tries a refused %s again', async (method) => {
    fetchMock.mockResolvedValueOnce(respond(429)).mockResolvedValue(respond(200))

    expect(await run(method)).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after two retries', async () => {
    fetchMock.mockResolvedValue(respond(429))

    expect(await run()).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('never repeats a POST', async () => {
    fetchMock.mockResolvedValue(respond(429))

    expect(await run('POST')).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('returns other errors at once', async () => {
    fetchMock.mockResolvedValue(respond(500))

    expect(await run()).toBe(500)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
