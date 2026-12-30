import { DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb'
import { ddb, queryAll, TableNames } from './dynamo.js'

// `expiresAt` lets DynamoDB's TTL sweep rows whose $disconnect never ran. A
// connection lasts at most 2 hours; 3 leaves margin. Expiry can be ~48h late,
// so readers still treat a failed send as a stale row.
const CONNECTION_TTL_SECONDS = 3 * 60 * 60

function expiresAt(): number {
  return Math.floor(Date.now() / 1000) + CONNECTION_TTL_SECONDS
}

export async function joinConversation(conversationId: string, connectionId: string): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: TableNames.connections,
      Item: { conversationId, connectionId, expiresAt: expiresAt() },
    })
  )
}

export async function leaveConversation(conversationId: string, connectionId: string): Promise<void> {
  await ddb.send(
    new DeleteCommand({
      TableName: TableNames.connections,
      Key: { conversationId, connectionId },
    })
  )
}

// The connection reads below are consistent: each can follow the write within
// milliseconds (connect, then send or create a conversation).

// The fan-out list.
export async function getConnectionIdsForConversation(conversationId: string): Promise<string[]> {
  const items = await queryAll({
    TableName: TableNames.connections,
    KeyConditionExpression: 'conversationId = :conversationId',
    ExpressionAttributeValues: { ':conversationId': conversationId },
    ProjectionExpression: 'connectionId',
    ConsistentRead: true,
  })
  return items.map((item) => item.connectionId as string)
}

// ConnectionUsersTable maps connectionId -> userId (all $disconnect has);
// UserConnectionsTable is its mirror: which sockets a user has open.
export async function rememberConnectionUser(connectionId: string, userId: string): Promise<void> {
  await Promise.all([
    ddb.send(
      new PutCommand({
        TableName: TableNames.connectionUsers,
        Item: { connectionId, userId, connectedAt: new Date().toISOString(), expiresAt: expiresAt() },
      })
    ),
    ddb.send(
      new PutCommand({ TableName: TableNames.userConnections, Item: { userId, connectionId, expiresAt: expiresAt() } })
    ),
  ])
}

export async function getConnectionUser(connectionId: string): Promise<string | null> {
  const result = await ddb.send(
    new GetCommand({ TableName: TableNames.connectionUsers, Key: { connectionId }, ConsistentRead: true })
  )
  return (result.Item?.userId as string | undefined) ?? null
}

// A push to a connection still in $connect gets the same 410 as a closed one,
// and its rows are already written. Past this age it must be connected or gone.
const CONNECTING_MS = 30_000

export async function isStillConnecting(connectionId: string): Promise<boolean> {
  const result = await ddb.send(
    new GetCommand({ TableName: TableNames.connectionUsers, Key: { connectionId }, ConsistentRead: true })
  )
  const connectedAt = result.Item?.connectedAt as string | undefined
  return connectedAt !== undefined && Date.now() - Date.parse(connectedAt) < CONNECTING_MS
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

export async function getConnectionIdsForUser(userId: string): Promise<string[]> {
  const items = await queryAll({
    TableName: TableNames.userConnections,
    KeyConditionExpression: 'userId = :userId',
    ExpressionAttributeValues: { ':userId': userId },
    ProjectionExpression: 'connectionId',
    ConsistentRead: true,
  })
  return items.map((item) => item.connectionId as string)
}

// How many of the user's sockets look open. A row past its expiry is one whose
// $disconnect never ran and TTL hasn't swept, so it isn't counted.
export async function countConnectionsForUser(userId: string): Promise<number> {
  const items = await queryAll({
    TableName: TableNames.userConnections,
    KeyConditionExpression: 'userId = :userId',
    FilterExpression: 'expiresAt > :now',
    ExpressionAttributeValues: { ':userId': userId, ':now': Math.floor(Date.now() / 1000) },
    ProjectionExpression: 'connectionId',
    ConsistentRead: true,
  })
  return items.length
}

// $connect only joins conversations that exist when the socket opens, so a new
// conversation joins its participants' open sockets by hand.
export async function joinUsersConnectionsToConversation(conversationId: string, userIds: string[]): Promise<void> {
  const connectionIds = (await Promise.all(userIds.map(getConnectionIdsForUser))).flat()
  await Promise.all(connectionIds.map((connectionId) => joinConversation(conversationId, connectionId)))
}
