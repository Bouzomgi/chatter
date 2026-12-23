import jwt, { type SignOptions } from 'jsonwebtoken'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { loadJwtSecret } from './loadJwtSecret.js'

export interface AuthPayload {
  userId: string
}

// The WebSocket ticket is signed with the same secret and carries the same
// userId as a session token, so it gets a distinct audience: a ticket is only
// good for opening a socket, and a session token is never accepted as one.
// Session tokens carry no audience.
const WS_AUDIENCE = 'ws'

// Tokens are signed and verified with HMAC-SHA256 only. Verification names the
// algorithm rather than trusting the token's own header, so a token that
// claims a different one (including `none`) is rejected.
const ALGORITHM = 'HS256'

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60

// Loaded once, when the Lambda container starts (top-level await; the
// functions are bundled as ES modules for this). A missing or bad secret then
// fails the whole invocation loudly instead of surfacing as "invalid token",
// which would make a broken deploy look like every user being logged out.
const SECRET = await loadJwtSecret(process.env)

function jwtSecret(): string {
  return SECRET
}

export function issueToken(userId: string, expiresIn: SignOptions['expiresIn'] = '7d'): string {
  return jwt.sign({ userId } satisfies AuthPayload, jwtSecret(), { expiresIn, algorithm: ALGORITHM })
}

// A short-lived token that is only good for opening a WebSocket (see
// verifyWsTicket). Expiry is its only limit: it can be reused until it runs out.
export function issueWsTicket(userId: string, expiresIn: SignOptions['expiresIn'] = '60s'): string {
  return jwt.sign({ userId } satisfies AuthPayload, jwtSecret(), { expiresIn, audience: WS_AUDIENCE, algorithm: ALGORITHM })
}

// The session cookie as a Set-Cookie string — HTTP API's `cookies` response
// field takes one string per cookie.
//
// Always Secure: this only ever runs behind HTTPS (CloudFront redirects HTTP,
// API Gateway serves HTTPS only), and the browser must never send the session
// over plain HTTP.
//
// SameSite=Strict works because the API is served from the client's own
// origin (CloudFront routes /api/* to API Gateway) — it would be rejected on
// a cross-site response.
export function tokenCookie(token: string): string {
  return `token=${token}; HttpOnly; Secure; SameSite=Strict; Max-Age=${SEVEN_DAYS_SECONDS}; Path=/`
}

export function clearTokenCookie(): string {
  return 'token=; HttpOnly; Secure; SameSite=Strict; Max-Age=0; Path=/'
}

function extractToken(cookies: string[] | undefined): string | null {
  if (!cookies) return null
  for (const cookie of cookies) {
    const [key, value] = cookie.split('=')
    if (key === 'token') return value ?? null
  }
  return null
}

// Session tokens only: anything with an audience (a WebSocket ticket) is
// rejected, so a ticket can't be used as a login.
export function verifyToken(token: string | undefined | null): AuthPayload | null {
  if (!token) return null
  const secret = jwtSecret()
  try {
    const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] }) as AuthPayload & { aud?: unknown }
    return payload.aud === undefined ? payload : null
  } catch {
    return null
  }
}

// WebSocket tickets only: a session token has no audience, so it fails here.
export function verifyWsTicket(token: string | undefined | null): AuthPayload | null {
  if (!token) return null
  const secret = jwtSecret()
  try {
    return jwt.verify(token, secret, { audience: WS_AUDIENCE, algorithms: [ALGORITHM] }) as AuthPayload
  } catch {
    return null
  }
}

// Reads the session from a request's cookies, or null if there isn't a valid
// one. Handlers use `withAuth` (withAuth.ts), which calls this and returns the
// 401 itself.
export function verifyRequest(event: APIGatewayProxyEventV2): AuthPayload | null {
  return verifyToken(extractToken(event.cookies))
}
