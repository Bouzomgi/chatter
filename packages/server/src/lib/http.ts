import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda'

export function json(
  statusCode: number,
  body: unknown,
  cookies?: string[],
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(cookies ? { cookies } : {}),
  }
}

export function conversationIdFrom(event: APIGatewayProxyEventV2): string | undefined {
  return event.pathParameters?.id
}

export function parseJsonBody(rawBody: string | undefined): unknown {
  if (!rawBody) return {}
  try {
    return JSON.parse(rawBody)
  } catch {
    return {}
  }
}
