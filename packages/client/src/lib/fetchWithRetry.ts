// The API's rate limit is shared by everyone, so a burst of other people's
// requests can get one refused. It clears within a second or two.
const RETRY_DELAYS_MS = [500, 1500]

// Not POST: there a 429 can also be a locked login or a daily cap, which
// trying again only makes worse.
const RETRYABLE = new Set(['GET', 'PUT', 'PATCH'])

export async function fetchWithRetry(url: string, options: RequestInit = {}): Promise<Response> {
  const retryable = RETRYABLE.has(options.method ?? 'GET')
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, options)
    if (res.status !== 429 || !retryable || attempt === RETRY_DELAYS_MS.length) return res
    // Spread out, so that requests refused together don't all return together.
    const delay = RETRY_DELAYS_MS[attempt] * (1 + Math.random())
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}
