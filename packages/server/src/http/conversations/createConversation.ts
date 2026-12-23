import { z } from 'zod'
import { joinUsersConnectionsToConversation } from '../../lib/connections.js'
import { findOrCreateConversation } from '../../lib/conversations.js'
import { json, parseJsonBody } from '../../lib/http.js'
import { getUsersByIds } from '../../lib/users.js'
import { withAuth } from '../../lib/withAuth.js'

// Well under BatchGetItem's 100-key limit, and far more than a group chat
// here needs. Without a cap, a long list fails in DynamoDB instead of
// answering with a clear 400.
export const MAX_PARTICIPANTS = 20

const createConversationSchema = z.object({
  participantIds: z.array(z.string().min(1)).min(1).max(MAX_PARTICIPANTS),
})

export const handler = withAuth(async (event, auth) => {
  const parsed = createConversationSchema.safeParse(parseJsonBody(event.body))
  if (!parsed.success) {
    const tooMany = parsed.error.issues.some((i) => i.code === 'too_big')
    return json(400, {
      error: tooMany
        ? `a conversation can have at most ${MAX_PARTICIPANTS} other people`
        : 'participantIds is required',
    })
  }
  // The same person listed twice is one participant. Left in, the length
  // check below would fail the lookup with a misleading 404.
  const participantIds = [...new Set(parsed.data.participantIds)]

  if (participantIds.includes(auth.userId)) {
    return json(400, { error: 'Cannot start a conversation with yourself' })
  }

  const targets = await getUsersByIds(participantIds)
  if (targets.length !== participantIds.length) {
    return json(404, { error: 'User not found' })
  }

  const { conversation, isNew } = await findOrCreateConversation([auth.userId, ...participantIds])

  // Sockets that are already open were joined only to the conversations that
  // existed when they connected, so join everyone's live sockets to this one.
  // (An existing conversation needs nothing: they joined it at connect.)
  // This is best effort: the conversation already exists, so a failure here
  // must not turn into an error for a request that succeeded. The cost of
  // missing is only that live delivery waits for a reload, as before.
  if (isNew) {
    try {
      await joinUsersConnectionsToConversation(conversation.conversationId, [auth.userId, ...participantIds])
    } catch (err) {
      console.error('could not join open sockets to the new conversation', err)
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
