import jwt, { type SignOptions } from 'jsonwebtoken'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { validateJwtSecret } from './jwtSecret.js'

export interface AuthPayload {
  userId: string
}

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60

// Read (and validated) on every use rather than at import, so a bad secret
// surfaces as a loud error on the first request instead of a module-load
// crash that hides the reason. It must stay outside verifyToken's try/catch:
// that block turns any error into "invalid token", which would make a missing
// secret look like every user being logged out.
function jwtSecret(): string {
  return validateJwtSecret(process.env.JWT_SECRET)
}

export function issueToken(userId: string, expiresIn: SignOptions['expiresIn'] = '7d'): string {
  return jwt.sign({ userId } satisfies AuthPayload, jwtSecret(), { expiresIn })
}

// Mirrors the original project's COOKIE_OPTS, expressed as a Set-Cookie
// string — HTTP API's `cookies` response field takes one string per cookie.
//
// Always Secure: this only ever runs behind HTTPS (CloudFront redirects HTTP,
// API Gateway serves HTTPS only), and the browser must never send the session
// over plain HTTP. (The original Express project made this conditional on
// NODE_ENV to allow http://localhost; Lambda doesn't set NODE_ENV, so that
// condition was always false in every deployed environment.)
//
// SameSite=Strict works because the API is served from the client's own
// origin (CloudFront routes /api/* and /ws to API Gateway) — it would be
// rejected on a cross-site response.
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

export function verifyToken(token: string | undefined | null): AuthPayload | null {
  if (!token) return null
  const secret = jwtSecret()
  try {
    return jwt.verify(token, secret) as AuthPayload
  } catch {
    return null
  }
}

// Stands in for the original project's requireAuth middleware. There's no
// middleware chain in a Lambda handler, so each authenticated handler calls
// this directly and returns 401 itself if it comes back null.
export function verifyRequest(event: APIGatewayProxyEventV2): AuthPayload | null {
  return verifyToken(extractToken(event.cookies))
}
