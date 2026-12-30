import * as z from 'zod'
import { decodeCursor } from '../../lib/cursor.js'
import { json } from '../../lib/http.js'
import { listUsersPage, USER_LIST_KEY } from '../../lib/users.js'
import { withAuth } from '../../lib/withAuth.js'

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().min(1).optional(),
})

export const handler = withAuth(async (event, auth) => {
  const query = querySchema.safeParse(event.queryStringParameters ?? {})
  if (!query.success) return json(400, { error: 'invalid query parameters' })

  const { limit, cursor } = query.data
  const startKey = cursor ? decodeCursor(cursor, ['userId', 'listKey', 'usernameLower']) : undefined
  if (startKey === null || (startKey && startKey.listKey !== USER_LIST_KEY))
    return json(400, { error: 'invalid cursor' })

  return json(200, await listUsersPage(auth.userId, limit, startKey))
})
