import type { APIGatewayProxyWebsocketHandlerV2 } from 'aws-lambda'
import { forgetConnectionUser, getConnectionUser, leaveConversation } from '../lib/connections.js'
import { forEachLimited } from '../lib/dynamo.js'
import { getLiveConversationIds } from '../lib/participants.js'

const LEAVE_CONCURRENCY = 25

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const connectionId = event.requestContext.connectionId

  const userId = await getConnectionUser(connectionId)
  if (!userId) {
    // Nothing recorded for this connection (e.g. $connect rejected it before
    // writing anything) — disconnect is still a success from API Gateway's
    // point of view.
    return { statusCode: 200, body: 'Disconnected' }
  }

  // First, so that a failure further on can't leave it counting. Rows missed
  // below are dropped when a push to them 410s.
  await forgetConnectionUser(connectionId, userId)
  const conversationIds = await getLiveConversationIds(userId)
  await forEachLimited(conversationIds, LEAVE_CONCURRENCY, (conversationId) =>
    leaveConversation(conversationId, connectionId)
  )

  return { statusCode: 200, body: 'Disconnected' }
}
