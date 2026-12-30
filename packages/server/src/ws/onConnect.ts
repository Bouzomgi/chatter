import type { APIGatewayProxyWebsocketHandlerV2 } from 'aws-lambda'
import { verifyWsTicket } from '../lib/auth.js'
import { joinConversation, rememberConnectionUser } from '../lib/connections.js'
import { getConversationIdsForUser } from '../lib/participants.js'

// The ticket (GET /auth/ws-ticket) arrives as ?token=; a session token is not accepted.
export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const auth = verifyWsTicket(event.queryStringParameters?.token)
  if (!auth) {
    return { statusCode: 401, body: 'Unauthorized' }
  }

  const connectionId = event.requestContext.connectionId
  // Recorded before the conversations are read, so that one created meanwhile is
  // either in that read or joins this socket itself.
  await rememberConnectionUser(connectionId, auth.userId)
  const conversationIds = await getConversationIdsForUser(auth.userId)
  await Promise.all(conversationIds.map((conversationId) => joinConversation(conversationId, connectionId)))

  return { statusCode: 200, body: 'Connected' }
}
