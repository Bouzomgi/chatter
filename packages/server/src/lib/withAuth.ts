import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'
import { verifyRequest, type AuthPayload } from './auth.js'
import { json } from './http.js'

// Wraps a handler so it only runs for a valid session: it verifies the cookie,
// answers 401 otherwise, and passes the user on. Saves repeating that check in
// every protected route.
export function withAuth(
  handler: (event: APIGatewayProxyEventV2, auth: AuthPayload) => Promise<APIGatewayProxyStructuredResultV2>,
): APIGatewayProxyHandlerV2 {
  return async (event) => {
    const auth = verifyRequest(event)
    if (!auth) return json(401, { error: 'Unauthorized' })
    return handler(event, auth)
  }
}
