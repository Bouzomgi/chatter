import type { APIGatewayProxyHandlerV2 } from 'aws-lambda'
import { clearTokenCookie } from '../../lib/auth.js'
import { isJsonRequest, json, notJson } from '../../lib/http.js'

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (!isJsonRequest(event)) return notJson()

  return json(200, { ok: true }, [clearTokenCookie()])
}
