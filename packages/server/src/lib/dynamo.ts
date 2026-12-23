import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'

const client = new DynamoDBClient({})

// Strip undefined attributes instead of throwing.
export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
})

export const TableNames = {
  users: process.env.USERS_TABLE!,
  usersByEmail: process.env.USERS_BY_EMAIL_TABLE!,
  usersByUsername: process.env.USERS_BY_USERNAME_TABLE!,
  participants: process.env.PARTICIPANTS_TABLE!,
  messages: process.env.MESSAGES_TABLE!,
  connections: process.env.CONNECTIONS_TABLE!,
  connectionUsers: process.env.CONNECTION_USERS_TABLE!,
  userConnections: process.env.USER_CONNECTIONS_TABLE!,
  conversations: process.env.CONVERSATIONS_TABLE!,
  conversationsByKey: process.env.CONVERSATIONS_BY_KEY_TABLE!,
}

export const IndexNames = {
  // GSI on ParticipantsTable (userId, conversationId): the reverse of the table key.
  participantsByUser: 'ByUserIndex',
}
