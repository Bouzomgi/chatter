// Env vars, so the same tests run against any stack.
function required(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is required (the deployed environment's URL; see packages/e2e/README.md)`)
  }
  return value.replace(/\/+$/, '')
}

export const API_URL = required('API_URL')
export const WS_URL = required('WS_URL')
export const CLIENT_URL = required('CLIENT_URL')

// Set where the stage is locked (packages/server/lib/staging-lock.ts).
export const ACCESS_KEY = process.env.STAGING_ACCESS_KEY || undefined
export const HTTP_API_URL = process.env.HTTP_API_URL?.replace(/\/+$/, '')
