import { timingSafeEqual } from 'crypto'
import type { APIGatewayRequestAuthorizerEventV2 } from 'aws-lambda'

// Non-prod only: see lib/staging-lock.ts.
export async function handler(event: APIGatewayRequestAuthorizerEventV2) {
  const given = Buffer.from(event.headers?.['x-origin-secret'] ?? '')
  const expected = Buffer.from(process.env.ORIGIN_SECRET ?? '')
  return { isAuthorized: expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected) }
}
