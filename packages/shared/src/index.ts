export type UserId = string
export type ConversationId = string

export interface User {
  id: UserId
  username: string
  email: string
  avatarIndex: number
  createdAt: string
}

export interface UserSummary {
  id: UserId
  username: string
  avatarIndex: number
}

export interface Message {
  id: string
  conversationId: ConversationId
  senderId: UserId
  body: string
  createdAt: string
  // Opaque pagination cursor — pass back as `before` to fetch the next page.
  // Not a bare message id: the server's storage key doesn't support looking
  // a message up by id alone, so this is a different (still opaque) value.
  cursor: string
}

export interface Conversation {
  id: ConversationId
  createdAt: string
  participants: UserSummary[]
  latestMessage: { body: string; senderId: UserId; createdAt: string } | null
  unread: boolean
}

// `GET /users` and `GET /conversations` return a page at a time. Pass
// `nextCursor` back as `?cursor=` for the next one; null means that was the last.
export interface UserPage {
  users: UserSummary[]
  nextCursor: string | null
}

export interface ConversationPage {
  conversations: Conversation[]
  nextCursor: string | null
}
