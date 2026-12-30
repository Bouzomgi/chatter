import jwt, { type SignOptions } from 'jsonwebtoken'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { loadJwtSecret } from './loadJwtSecret.js'

export interface AuthPayload {
  userId: string
}

// A WebSocket ticket is signed like a session token, so it gets its own
// audience: a ticket only opens a socket, and a session token never does.
// Session tokens carry no audience.
const WS_AUDIENCE = 'ws'

// Verification names the algorithm instead of trusting the token's header, so a
// token claiming another one (including `none`) is rejected.
const ALGORITHM = 'HS256'

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60

// Loaded once at cold start. A missing or bad secret then fails loudly instead
// of looking like every user being logged out.
const SECRET = await loadJwtSecret(process.env)

function jwtSecret(): string {
  return SECRET
}

export function issueToken(userId: string, expiresIn: SignOptions['expiresIn'] = '7d'): string {
  return jwt.sign({ userId } satisfies AuthPayload, jwtSecret(), { expiresIn, algorithm: ALGORITHM })
}

export function issueWsTicket(userId: string, expiresIn: SignOptions['expiresIn'] = '60s'): string {
  return jwt.sign({ userId } satisfies AuthPayload, jwtSecret(), {
    expiresIn,
    audience: WS_AUDIENCE,
    algorithm: ALGORITHM,
  })
}

// The __Host- prefix makes the browser refuse the cookie unless it is Secure, for
// the whole site and this host only, so a subdomain can't plant one.
const COOKIE_NAME = '__Host-token'

// Always Secure: the session must never travel over plain HTTP. SameSite=Strict
// works because the API is served from the client's own origin (via CloudFront).
export function tokenCookie(token: string): string {
  return `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Strict; Max-Age=${SEVEN_DAYS_SECONDS}; Path=/`
}

export function clearTokenCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Max-Age=0; Path=/`
}

function extractToken(cookies: string[] | undefined): string | null {
  if (!cookies) return null
  for (const cookie of cookies) {
    const [key, value] = cookie.split('=')
    if (key === COOKIE_NAME) return value ?? null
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

// Handlers use `withAuth` (withAuth.ts), which calls this and returns the 401.
export function verifyRequest(event: APIGatewayProxyEventV2): AuthPayload | null {
  return verifyToken(extractToken(event.cookies))
}
