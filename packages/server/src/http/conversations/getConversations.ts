import * as z from 'zod'
import { decodeCursor } from '../../lib/cursor.js'
import { json } from '../../lib/http.js'
import { getParticipantsForConversation, listActivityPage } from '../../lib/participants.js'
import { getUsersByIds } from '../../lib/users.js'
import { withAuth } from '../../lib/withAuth.js'

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).optional(),
})

// A page of the caller's conversations, newest activity first. A conversation
// stays out of the list until its first message is sent, because only then does
// it have a row in the activity index.
export const handler = withAuth(async (event, auth) => {
  const query = querySchema.safeParse(event.queryStringParameters ?? {})
  if (!query.success) return json(400, { error: 'invalid query parameters' })

  const { limit, cursor } = query.data
  const startKey = cursor ? decodeCursor(cursor, ['userId', 'conversationId', 'lastActivityAt']) : undefined
  // A cursor for another user's list would make DynamoDB reject the query.
  if (startKey === null || (startKey && startKey.userId !== auth.userId)) return json(400, { error: 'invalid cursor' })

  const { rows, nextCursor } = await listActivityPage(auth.userId, limit, startKey)

  const participantLists = await Promise.all(rows.map((row) => getParticipantsForConversation(row.conversationId)))
  const otherIds = participantLists.map((list) => list.filter((p) => p.userId !== auth.userId).map((p) => p.userId))
  // One lookup for the whole page.
  const users = new Map((await getUsersByIds([...new Set(otherIds.flat())])).map((u) => [u.userId, u]))

  const conversations = rows.map((row, i) => ({
    id: row.conversationId,
    createdAt: row.conversationCreatedAt ?? row.lastActivityAt,
    participants: otherIds[i]
      .flatMap((id) => users.get(id) ?? [])
      .map((u) => ({ id: u.userId, username: u.username, avatarIndex: u.avatarIndex }))
      .sort((a, b) => a.username.localeCompare(b.username)),
    latestMessage: row.latestMessage,
    unread: !row.seen,
  }))

  return json(200, { conversations, nextCursor })
})
