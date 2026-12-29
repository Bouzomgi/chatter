// A page cursor is DynamoDB's LastEvaluatedKey, passed through the client as an
// opaque string. The client controls what it sends back, so decoding checks the
// key has exactly the expected string attributes before it reaches a query.
// Longer than any key attribute. An empty one would be refused by DynamoDB.
const MAX_ATTRIBUTE_LENGTH = 256

export function encodeCursor(key: Record<string, unknown> | undefined): string | null {
  return key ? Buffer.from(JSON.stringify(key)).toString('base64url') : null
}

export function decodeCursor(raw: string, attributes: string[]): Record<string, string> | null {
  try {
    const key: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (typeof key !== 'object' || key === null || Array.isArray(key)) return null
    const record = key as Record<string, unknown>
    const names = Object.keys(record)
    if (names.length !== attributes.length) return null
    const bounded = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= MAX_ATTRIBUTE_LENGTH
    if (!attributes.every((a) => bounded(record[a]))) return null
    return record as Record<string, string>
  } catch {
    return null
  }
}
