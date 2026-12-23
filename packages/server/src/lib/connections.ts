import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, TableNames } from './dynamo.js'

// `expiresAt` lets DynamoDB's TTL sweep rows whose $disconnect never ran. A
// connection lasts at most 2 hours; 3 leaves margin. Expiry can be ~48h late,
// so readers still treat a failed send as a stale row.
const CONNECTION_TTL_SECONDS = 3 * 60 * 60

function expiresAt(): number {
  return Math.floor(Date.now() / 1000) + CONNECTION_TTL_SECONDS
}

// ConnectionsTable: who's listening to a conversation (the fan-out list).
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

// Who's listening to this conversation right now: the fan-out list.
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

// ConnectionUsersTable maps connectionId -> userId (all $disconnect has);
// UserConnectionsTable is its mirror: which sockets a user has open.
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

// $connect only joins conversations that exist when the socket opens, so a new
// conversation joins its participants' open sockets by hand.
export async function joinUsersConnectionsToConversation(conversationId: string, userIds: string[]): Promise<void> {
  const connectionIds = (await Promise.all(userIds.map(getConnectionIdsForUser))).flat()
  await Promise.all(connectionIds.map((connectionId) => joinConversation(conversationId, connectionId)))
}
