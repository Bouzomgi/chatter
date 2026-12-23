import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

// Rows in the three connection tables carry an `expiresAt` (epoch seconds)
// that DynamoDB's TTL uses to sweep them. A clean $disconnect is not
// guaranteed, so without it a dead connection's rows would stay forever. A
// WebSocket API connection lasts at most 2 hours; 3 leaves margin. Expiry is
// a backstop, not exact (DynamoDB may delete up to ~48h late), so readers
// still treat a failed send to a listed connection as a stale row.
const CONNECTION_TTL_SECONDS = 3 * 60 * 60

function expiresAt(): number {
  return Math.floor(Date.now() / 1000) + CONNECTION_TTL_SECONDS
}

// ConnectionsTable (conversationId, connectionId) is Socket.io's room
// membership made durable — "who's currently listening to this
// conversation." $connect populates it, $disconnect clears it, and the
// sendMessage Lambda (step 4) queries it to fan out.
export async function joinConversation(conversationId: string, connectionId: string): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: TableNames.connections,
      Item: { conversationId, connectionId, expiresAt: expiresAt() },
    }),
  )
}

export async function leaveConversation(conversationId: string, connectionId: string): Promise<void> {
  await ddb.send(
    new DeleteCommand({
      TableName: TableNames.connections,
      Key: { conversationId, connectionId },
    }),
  )
}

// Who's listening to this conversation right now — this is the manual
// fan-out list that stands in for Socket.io's `io.to(room).emit()`.
export async function getConnectionIdsForConversation(conversationId: string): Promise<string[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TableNames.connections,
      KeyConditionExpression: 'conversationId = :conversationId',
      ExpressionAttributeValues: { ':conversationId': conversationId },
      ProjectionExpression: 'connectionId',
    }),
  )
  return (result.Items ?? []).map((item) => item.connectionId as string)
}

// ConnectionUsersTable (connectionId -> userId) has no Socket.io equivalent —
// it exists because $disconnect only gets a connectionId, and there's
// nothing else that maps a bare connectionId back to the user it belongs to.
//
// UserConnectionsTable (userId, connectionId) is its mirror image: "which
// sockets does this user have open right now." Creating a conversation needs
// it to join the participants' already-open sockets. It's a table of its own
// rather than a GSI on ConnectionUsersTable because a new index can't be
// queried while it backfills (minutes, right after a deploy), whereas a new
// table is usable the moment it exists.
export async function rememberConnectionUser(connectionId: string, userId: string): Promise<void> {
  await Promise.all([
    ddb.send(
      new PutCommand({
        TableName: TableNames.connectionUsers,
        Item: { connectionId, userId, connectedAt: new Date().toISOString(), expiresAt: expiresAt() },
      }),
    ),
    ddb.send(new PutCommand({ TableName: TableNames.userConnections, Item: { userId, connectionId, expiresAt: expiresAt() } })),
  ])
}

export async function getConnectionUser(connectionId: string): Promise<string | null> {
  const result = await ddb.send(
    new GetCommand({ TableName: TableNames.connectionUsers, Key: { connectionId } }),
  )
  return (result.Item?.userId as string | undefined) ?? null
}

// Pass `userId` when the caller already looked it up, to skip a read.
export async function forgetConnectionUser(connectionId: string, userId?: string | null): Promise<void> {
  const owner = userId ?? (await getConnectionUser(connectionId))
  await Promise.all([
    ddb.send(new DeleteCommand({ TableName: TableNames.connectionUsers, Key: { connectionId } })),
    owner
      ? ddb.send(new DeleteCommand({ TableName: TableNames.userConnections, Key: { userId: owner, connectionId } }))
      : undefined,
  ])
}

// Which sockets this user has open right now.
export async function getConnectionIdsForUser(userId: string): Promise<string[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TableNames.userConnections,
      KeyConditionExpression: 'userId = :userId',
      ExpressionAttributeValues: { ':userId': userId },
      ProjectionExpression: 'connectionId',
    }),
  )
  return (result.Items ?? []).map((item) => item.connectionId as string)
}

// $connect joins a socket to the conversations that exist when it opens. A
// conversation created later has to be joined by hand, or its participants'
// open sockets never receive its messages until they reload.
export async function joinUsersConnectionsToConversation(conversationId: string, userIds: string[]): Promise<void> {
  const connectionIds = (await Promise.all(userIds.map(getConnectionIdsForUser))).flat()
  await Promise.all(connectionIds.map((connectionId) => joinConversation(conversationId, connectionId)))
}
