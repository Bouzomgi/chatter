import { conversationIdFrom, json } from '../../lib/http.js'
import { isParticipant, markRead } from '../../lib/participants.js'
import { withAuth } from '../../lib/withAuth.js'

export const handler = withAuth(async (event, auth) => {
  const conversationId = conversationIdFrom(event)
  if (!conversationId) {
    return json(400, { error: 'conversation id is required' })
  }

  if (!(await isParticipant(conversationId, auth.userId))) {
    return json(403, { error: 'Forbidden' })
  }

  await markRead(conversationId, auth.userId)
  return { statusCode: 204 }
})
