import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'

export function json(statusCode: number, body: unknown, cookies?: string[]): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(cookies ? { cookies } : {}),
  }
}

// A page on another site can't send this type without a CORS preflight, which
// this API never allows, so it can't post to us with a plain form.
export function isJsonRequest(event: APIGatewayProxyEventV2): boolean {
  return event.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json'
}

export function notJson(): APIGatewayProxyStructuredResultV2 {
  return json(415, { error: 'content type must be application/json' })
}

// IDs are UUIDs; this leaves room without letting a huge value reach DynamoDB as a key.
export const MAX_ID_LENGTH = 64

export function conversationIdFrom(event: APIGatewayProxyEventV2): string | undefined {
  const id = event.pathParameters?.id
  return id && id.length <= MAX_ID_LENGTH ? id : undefined
}

export function parseJsonBody(rawBody: string | undefined): unknown {
  if (!rawBody) return {}
  try {
    return JSON.parse(rawBody)
  } catch {
    return {}
  }
}
