import * as z from 'zod'
import {
  ApiGatewayManagementApiClient,
  GoneException,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi'
import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyWebsocketHandlerV2 } from 'aws-lambda'
import {
  forgetConnectionUser,
  getConnectionIdsForConversation,
  getConnectionUser,
  isStillConnecting,
  leaveConversation,
} from '../lib/connections.js'
import { forEachLimited } from '../lib/dynamo.js'
import { MAX_ID_LENGTH, parseJsonBody } from '../lib/http.js'
import { DELIVERY_FAILED } from '../lib/logMessages.js'
import { countMessage } from '../lib/messageLimit.js'
import { createMessage } from '../lib/messages.js'
import { isParticipant, recordMessage } from '../lib/participants.js'

const sendMessageSchema = z.object({
  conversationId: z.string().min(1).max(MAX_ID_LENGTH),
  body: z
    .string()
    .min(1)
    .max(4000)
    .transform((s) => s.trim())
    .refine((s) => s.length > 0, { message: 'body is required' }),
})

// The stage/domain is only known at invocation time. Kept between invocations,
// so that each message doesn't open a new connection to API Gateway.
const managementClients = new Map<string, ApiGatewayManagementApiClient>()

function managementClientFor(event: APIGatewayProxyWebsocketEventV2) {
  const { domainName, stage } = event.requestContext
  const endpoint = `https://${domainName}/${stage}`
  const client = managementClients.get(endpoint) ?? new ApiGatewayManagementApiClient({ endpoint })
  managementClients.set(endpoint, client)
  return client
}

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const connectionId = event.requestContext.connectionId

  const senderId = await getConnectionUser(connectionId)
  // The client gets no reply to a refused send, so log why it went unanswered.
  if (!senderId) {
    console.warn('refused message: unknown connection', connectionId)
    return { statusCode: 401, body: 'Unauthorized' }
  }

  const parsed = sendMessageSchema.safeParse(parseJsonBody(event.body))
  // Looked up together to save a round trip. Every message counts towards the
  // limit, invalid ones too.
  const [allowed, member] = await Promise.all([
    countMessage(senderId),
    parsed.success && isParticipant(parsed.data.conversationId, senderId),
  ])
  if (!allowed) {
    console.warn('refused message: over the per-minute limit', connectionId)
    return { statusCode: 429, body: 'too many messages' }
  }
  if (!parsed.success) {
    return { statusCode: 400, body: 'invalid message' }
  }
  if (!member) {
    console.warn('refused message: not a participant', connectionId)
    return { statusCode: 403, body: 'not a participant' }
  }
  const { conversationId, body } = parsed.data

  const message = await createMessage(conversationId, senderId, body)
  // Recorded before the push: a client that doesn't know this conversation
  // refetches its list as soon as the push arrives, and the list only has
  // recorded ones. A failure to record still pushes, since the message itself is
  // saved. The listeners can be looked up meanwhile.
  const [recorded, listeners] = await Promise.allSettled([
    recordMessage(message),
    getConnectionIdsForConversation(conversationId),
  ])
  if (listeners.status === 'rejected') throw listeners.reason
  await broadcast(managementClientFor(event), conversationId, listeners.value, connectionId, message)
  if (recorded.status === 'rejected') throw recorded.reason

  return { statusCode: 200, body: 'sent' }
}

// Posts to at most this many connections at once (see forEachLimited).
const BROADCAST_CONCURRENCY = 25

// A stale connection (closed without a clean $disconnect) is cleaned out when
// it 410s, unless it's new enough to be one that hasn't finished connecting. Any other delivery failure is logged and skipped: the message is
// already saved, so failing the send would make the sender retry and store it
// twice, and one bad connection shouldn't cost everyone else the push.
//
// The sender's connection is always included, even with no Connections entry
// (a socket opened before the conversation existed), so they get their own echo.
async function broadcast(
  client: ApiGatewayManagementApiClient,
  conversationId: string,
  listenerIds: string[],
  senderConnectionId: string,
  payload: unknown
): Promise<void> {
  const connectionIds = [...new Set([...listenerIds, senderConnectionId])]
  const data = Buffer.from(JSON.stringify({ type: 'message:new', message: payload }))

  await forEachLimited(connectionIds, BROADCAST_CONCURRENCY, async (connectionId) => {
    try {
      await client.send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: data }))
    } catch (err) {
      if (err instanceof GoneException) {
        // A failed cleanup mustn't reject: that would abandon the other pushes.
        try {
          // It will catch up by fetching once it's connected.
          if (await isStillConnecting(connectionId)) return
          console.warn('dropped a closed connection', connectionId, { isSender: connectionId === senderConnectionId })
          await Promise.all([leaveConversation(conversationId, connectionId), forgetConnectionUser(connectionId)])
        } catch (cleanup) {
          console.error('could not drop a closed connection', connectionId, cleanup)
        }
        return
      }
      console.error(DELIVERY_FAILED, connectionId, err)
    }
  })
}
