// Where the deployed environment lives. Taken from env vars so the same
// tests run against any stack (prod, staging) — see DEPLOY.md.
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
export const CLIENT_ORIGIN = new URL(CLIENT_URL).origin
