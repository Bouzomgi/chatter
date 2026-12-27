/**
 * Requests the site and the API on a schedule, so an outage is noticed even when
 * nobody is using them. Throwing is what raises the alarm (lib/health-check.ts).
 */
const ATTEMPTS = 2
const TIMEOUT_MS = 5000

async function check(url: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!res.ok) throw new Error(`answered ${res.status}`)
      return
    } catch (err) {
      // One blip isn't an outage.
      if (attempt === ATTEMPTS) throw new Error(`${url}: ${(err as Error).message}`)
    }
  }
}

export async function handler(): Promise<void> {
  const site = process.env.SITE_URL
  await Promise.all([check(`${site}/`), check(`${site}/api/health`)])
}
