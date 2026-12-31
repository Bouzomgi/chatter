import type { APIGatewayProxyWebsocketHandlerV2 } from 'aws-lambda'
import { verifyWsTicket } from '../lib/auth.js'
import {
  countConnectionsForUser,
  forgetConnectionUser,
  joinConversation,
  rememberConnectionUser,
} from '../lib/connections.js'
import { forEachLimited } from '../lib/dynamo.js'
import { getConversationIdsForUser } from '../lib/participants.js'

// One per tab or device, so far more than anyone opens. Every message is posted
// to each of them, so it stops a script multiplying that cost.
export const MAX_CONNECTIONS_PER_USER = 20
const JOIN_CONCURRENCY = 25

// The ticket (GET /auth/ws-ticket) arrives as ?token=; a session token is not accepted.
export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const auth = verifyWsTicket(event.queryStringParameters?.token)
  if (!auth) {
    return { statusCode: 401, body: 'Unauthorized' }
  }

  const connectionId = event.requestContext.connectionId
  // A refused or failed $connect gets no $disconnect, so both clean up here, or
  // the row would go on counting towards the user's limit.
  const forget = () => forgetConnectionUser(connectionId, auth.userId)
  try {
    // Recorded before the conversations are read, so that one created meanwhile is
    // either in that read or joins this socket itself.
    await rememberConnectionUser(connectionId, auth.userId)
    // Counted after recording, so that connections arriving together each see the
    // others and can't all slip in under the limit.
    if ((await countConnectionsForUser(auth.userId)) > MAX_CONNECTIONS_PER_USER) {
      await forget()
      console.warn('refused connection: too many open for the user', connectionId)
      return { statusCode: 429, body: 'too many connections' }
    }
    const conversationIds = await getConversationIdsForUser(auth.userId)
    // A few at a time: all at once, a user in very many conversations would be
    // throttled or run out of connections before the timeout.
    await forEachLimited(conversationIds, JOIN_CONCURRENCY, (conversationId) =>
      joinConversation(conversationId, connectionId)
    )
  } catch (err) {
    await forget().catch((cleanup) => console.error('could not forget a failed connection', connectionId, cleanup))
    throw err
  }

  return { statusCode: 200, body: 'Connected' }
}
