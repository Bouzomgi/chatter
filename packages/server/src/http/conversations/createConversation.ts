import * as z from 'zod'
import { joinUsersConnectionsToConversation } from '../../lib/connections.js'
import { findOrCreateConversation } from '../../lib/conversations.js'
import { isJsonRequest, json, MAX_ID_LENGTH, notJson, parseJsonBody } from '../../lib/http.js'
import { getUsersByIds } from '../../lib/users.js'
import { withAuth } from '../../lib/withAuth.js'
import { SOCKET_JOIN_FAILED } from '../../lib/logMessages.js'

// Well under BatchGetItem's 100-key limit; without a cap a long list fails in
// DynamoDB instead of answering with a clear 400.
const MAX_PARTICIPANTS = 20

const createConversationSchema = z.object({
  participantIds: z.array(z.string().min(1).max(MAX_ID_LENGTH)).min(1).max(MAX_PARTICIPANTS),
})

export const handler = withAuth(async (event, auth) => {
  if (!isJsonRequest(event)) return notJson()

  const parsed = createConversationSchema.safeParse(parseJsonBody(event.body))
  if (!parsed.success) {
    const tooMany = parsed.error.issues.some((i) => i.code === 'too_big')
    return json(400, {
      error: tooMany
        ? `a conversation can have at most ${MAX_PARTICIPANTS} other people`
        : 'participantIds is required',
    })
  }
  // Dedupe: a repeated id would fail the length check below with a misleading 404.
  const participantIds = [...new Set(parsed.data.participantIds)]

  if (participantIds.includes(auth.userId)) {
    return json(400, { error: 'Cannot start a conversation with yourself' })
  }

  const targets = await getUsersByIds(participantIds)
  if (targets.length !== participantIds.length) {
    return json(404, { error: 'User not found' })
  }

  const result = await findOrCreateConversation(auth.userId, [auth.userId, ...participantIds])
  if (!result) {
    return json(429, { error: 'too many new conversations today' })
  }
  const { conversation, isNew } = result

  // Open sockets only joined conversations that existed when they connected, so
  // join them to this new one. Best effort: a failure must not fail a request
  // that succeeded; live delivery just waits for a reload.
  if (isNew) {
    try {
      await joinUsersConnectionsToConversation(conversation.conversationId, [auth.userId, ...participantIds])
    } catch (err) {
      console.error(SOCKET_JOIN_FAILED, err)
    }
  }

  const participants = targets
    .map((u) => ({ id: u.userId, username: u.username, avatarIndex: u.avatarIndex }))
    .sort((a, b) => a.username.localeCompare(b.username))

  return json(isNew ? 201 : 200, {
    id: conversation.conversationId,
    createdAt: conversation.createdAt,
    participants,
  })
})
