import { useEffect, useReducer, useRef } from 'react'
import type { Conversation, ConversationPage, Message, UserPage, UserSummary } from '@chatter/shared'
import { useAuth } from '../context/auth.js'
import { useSocket } from '../context/socket.js'
import { api } from '../lib/api.js'
import { socket } from '../lib/socket.js'
import { useIsWide } from '../lib/useIsWide.js'

interface State {
  conversations: Conversation[]
  // Where the next page of conversations starts; null once all are loaded.
  conversationsCursor: string | null
  messages: Record<string, Message[]>
  // Live messages for a conversation whose history hasn't loaded; merged in by id when it does.
  buffered: Record<string, Message[]>
  hasMore: Record<string, boolean>
  // Conversations whose history fetch failed, so the page can offer a retry.
  historyFailed: Record<string, boolean>
  users: UserSummary[]
  usersCursor: string | null
  activeConversationId: string | null
  savedConversationId: string | null
  pendingUsers: UserSummary[]
  showUserList: boolean
  loaded: boolean
}

type Action =
  | { type: 'SET_CONVERSATIONS'; conversations: Conversation[]; nextCursor: string | null }
  | { type: 'APPEND_CONVERSATIONS'; conversations: Conversation[]; nextCursor: string | null }
  | { type: 'SET_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean }
  | { type: 'PREPEND_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean }
  | { type: 'APPEND_MESSAGE'; message: Message }
  | { type: 'HISTORY_FAILED'; conversationId: string; failed: boolean }
  | { type: 'SET_USERS'; users: UserSummary[]; nextCursor: string | null }
  | { type: 'APPEND_USERS'; users: UserSummary[]; nextCursor: string | null }
  | { type: 'SET_ACTIVE'; conversationId: string }
  | { type: 'UPSERT_CONVERSATION'; conversation: Conversation }
  | { type: 'TOGGLE_USER_LIST' }
  | { type: 'CLOSE_CONVERSATION' }
  | { type: 'TOGGLE_PENDING_USER'; user: UserSummary }
  | { type: 'PREVIEW_CONVERSATION'; conversationId: string | null }
  | { type: 'CLEAR_PENDING_USERS' }
  | { type: 'MARK_UNREAD'; conversationId: string }
  | { type: 'MARK_READ'; conversationId: string }

function byCursor(a: Message, b: Message) {
  return a.cursor < b.cursor ? -1 : a.cursor > b.cursor ? 1 : 0
}

function byLatestMessage(a: Conversation, b: Conversation) {
  const aTime = a.latestMessage?.createdAt ?? a.createdAt
  const bTime = b.latestMessage?.createdAt ?? b.createdAt
  return new Date(bTime).getTime() - new Date(aTime).getTime()
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    // The first page, fetched on load and again on reconnect or when an unknown
    // conversation shows up. Once loaded it refreshes those entries in place
    // and keeps the older pages already scrolled in, along with their cursor.
    case 'SET_CONVERSATIONS': {
      const fresh = new Set(action.conversations.map((c) => c.id))
      const older = state.loaded ? state.conversations.filter((c) => !fresh.has(c.id)) : []
      return {
        ...state,
        conversations: [...action.conversations, ...older].sort(byLatestMessage),
        conversationsCursor: state.loaded ? state.conversationsCursor : action.nextCursor,
        loaded: true,
      }
    }
    case 'APPEND_CONVERSATIONS': {
      const known = new Set(state.conversations.map((c) => c.id))
      return {
        ...state,
        conversations: [...state.conversations, ...action.conversations.filter((c) => !known.has(c.id))].sort(
          byLatestMessage
        ),
        conversationsCursor: action.nextCursor,
      }
    }
    case 'SET_MESSAGES': {
      const buffered = state.buffered[action.conversationId] ?? []
      const known = new Set(action.messages.map((m) => m.id))
      const merged = [...action.messages, ...buffered.filter((m) => !known.has(m.id))].sort(byCursor)
      const { [action.conversationId]: _drained, ...stillBuffered } = state.buffered
      return {
        ...state,
        messages: { ...state.messages, [action.conversationId]: merged },
        buffered: stillBuffered,
        hasMore: { ...state.hasMore, [action.conversationId]: action.hasMore },
      }
    }
    case 'HISTORY_FAILED':
      return { ...state, historyFailed: { ...state.historyFailed, [action.conversationId]: action.failed } }
    case 'PREPEND_MESSAGES':
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.conversationId]: [...action.messages, ...(state.messages[action.conversationId] ?? [])],
        },
        hasMore: { ...state.hasMore, [action.conversationId]: action.hasMore },
      }
    case 'APPEND_MESSAGE': {
      // A live message must not create a one-message list for an unfetched
      // conversation: opening it later would look loaded, skip the fetch, and
      // show only that message. Buffer it instead; the preview still updates.
      const loaded = state.messages[action.message.conversationId]
      const pending = state.buffered[action.message.conversationId] ?? []
      if ((loaded ?? pending).some((m) => m.id === action.message.id)) return state
      const updated = state.conversations.map((c) =>
        c.id === action.message.conversationId
          ? {
              ...c,
              latestMessage: {
                body: action.message.body,
                senderId: action.message.senderId,
                createdAt: action.message.createdAt,
              },
            }
          : c
      )
      return {
        ...state,
        messages: loaded
          ? { ...state.messages, [action.message.conversationId]: [...loaded, action.message] }
          : state.messages,
        buffered: loaded
          ? state.buffered
          : { ...state.buffered, [action.message.conversationId]: [...pending, action.message] },
        conversations: updated.sort(byLatestMessage),
      }
    }
    case 'SET_USERS':
      return { ...state, users: action.users, usersCursor: action.nextCursor }
    case 'APPEND_USERS': {
      const known = new Set(state.users.map((u) => u.id))
      return {
        ...state,
        users: [...state.users, ...action.users.filter((u) => !known.has(u.id))],
        usersCursor: action.nextCursor,
      }
    }
    case 'SET_ACTIVE':
      return {
        ...state,
        activeConversationId: action.conversationId,
        showUserList: false,
        pendingUsers: [],
        savedConversationId: null,
      }
    case 'UPSERT_CONVERSATION': {
      const exists = state.conversations.some((c) => c.id === action.conversation.id)
      const conversations = exists
        ? state.conversations
        : [...state.conversations, action.conversation].sort(byLatestMessage)
      return {
        ...state,
        conversations,
        activeConversationId: action.conversation.id,
        showUserList: false,
        pendingUsers: [],
        savedConversationId: null,
      }
    }
    case 'TOGGLE_USER_LIST':
      if (!state.showUserList) {
        return {
          ...state,
          showUserList: true,
          pendingUsers: [],
          savedConversationId: state.activeConversationId,
          activeConversationId: null,
        }
      } else {
        return {
          ...state,
          showUserList: false,
          pendingUsers: [],
          activeConversationId: state.savedConversationId,
          savedConversationId: null,
        }
      }
    case 'CLOSE_CONVERSATION':
      return { ...state, activeConversationId: null }
    case 'TOGGLE_PENDING_USER': {
      const exists = state.pendingUsers.some((u) => u.id === action.user.id)
      return {
        ...state,
        pendingUsers: exists
          ? state.pendingUsers.filter((u) => u.id !== action.user.id)
          : [...state.pendingUsers, action.user],
      }
    }
    case 'PREVIEW_CONVERSATION':
      return { ...state, activeConversationId: action.conversationId }
    case 'CLEAR_PENDING_USERS':
      return { ...state, pendingUsers: [] }
    case 'MARK_UNREAD':
      return {
        ...state,
        conversations: state.conversations.map((c) => (c.id === action.conversationId ? { ...c, unread: true } : c)),
      }
    case 'MARK_READ':
      return {
        ...state,
        conversations: state.conversations.map((c) => (c.id === action.conversationId ? { ...c, unread: false } : c)),
      }
    default:
      return state
  }
}

const initialState: State = {
  conversations: [],
  conversationsCursor: null,
  messages: {},
  buffered: {},
  hasMore: {},
  historyFailed: {},
  users: [],
  usersCursor: null,
  activeConversationId: null,
  savedConversationId: null,
  pendingUsers: [],
  showUserList: false,
  loaded: false,
}

export function useChat() {
  const { user } = useAuth()
  const { setActiveConversationId } = useSocket()
  const [state, dispatch] = useReducer(reducer, initialState)
  const activeConvRef = useRef<string | null>(null)
  const hasAutoSelectedRef = useRef(false)
  const isWide = useIsWide()
  const userRef = useRef(user)
  // Readable from the socket handler below, which is set up once and would see a stale list.
  const knownConversationIdsRef = useRef(new Set<string>())

  useEffect(() => {
    knownConversationIdsRef.current = new Set(state.conversations.map((c) => c.id))
  }, [state.conversations])

  useEffect(() => {
    userRef.current = user
  }, [user])

  // Auto-select the first conversation once; the ref stops it re-selecting after the user navigates away.
  // Not on a phone, where that would skip past the list.
  useEffect(() => {
    if (
      isWide &&
      !hasAutoSelectedRef.current &&
      state.conversations.length > 0 &&
      state.activeConversationId === null
    ) {
      hasAutoSelectedRef.current = true
      selectConversation(state.conversations[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.conversations, isWide])

  useEffect(() => {
    function fetchFirstPage() {
      return api
        .get('/conversations')
        .then((r) => r.json())
        .then((page: ConversationPage) => {
          dispatch({ type: 'SET_CONVERSATIONS', conversations: page.conversations, nextCursor: page.nextCursor })
        })
    }

    fetchFirstPage()

    function refetchConversations() {
      fetchFirstPage()
    }

    // Conversations created while disconnected only show up on a refetch.
    socket.on('reconnect', refetchConversations)

    function onMessageNew(message: Message) {
      // A conversation started after we loaded: the server joined this socket to
      // it, so its messages arrive live, but it isn't in our list yet.
      if (!knownConversationIdsRef.current.has(message.conversationId)) {
        fetchFirstPage().then(() => {
          if (message.senderId !== userRef.current!.id && message.conversationId !== activeConvRef.current) {
            dispatch({ type: 'MARK_UNREAD', conversationId: message.conversationId })
          }
        })
        return
      }
      dispatch({ type: 'APPEND_MESSAGE', message })
      if (message.conversationId === activeConvRef.current) {
        api.patch(`/conversations/${message.conversationId}/read`)
      } else if (message.senderId !== userRef.current!.id) {
        dispatch({ type: 'MARK_UNREAD', conversationId: message.conversationId })
      }
    }

    socket.on('message:new', onMessageNew)

    return () => {
      socket.off('message:new', onMessageNew)
      socket.off('reconnect', refetchConversations)
      setActiveConversationId(null)
    }
    // Runs once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function fetchMessages(id: string) {
    const data: { messages: Message[]; hasMore: boolean } = await api
      .get(`/conversations/${id}/messages`)
      .then((r) => r.json())
    dispatch({ type: 'SET_MESSAGES', conversationId: id, messages: data.messages, hasMore: data.hasMore })
  }

  async function selectConversation(id: string) {
    // Select first, then fetch, so the spinner shows instead of a stale view.
    // Live messages landing meanwhile are buffered (see SET_MESSAGES), and a slow
    // response for a conversation you've left can't switch you back.
    dispatch({ type: 'SET_ACTIVE', conversationId: id })
    dispatch({ type: 'MARK_READ', conversationId: id })
    activeConvRef.current = id
    setActiveConversationId(id)
    api.patch(`/conversations/${id}/read`)
    if (!state.messages[id]) {
      await loadHistory(id)
    }
  }

  function closeConversation() {
    dispatch({ type: 'CLOSE_CONVERSATION' })
    activeConvRef.current = null
    setActiveConversationId(null)
  }

  async function loadHistory(id: string) {
    dispatch({ type: 'HISTORY_FAILED', conversationId: id, failed: false })
    try {
      await fetchMessages(id)
    } catch {
      dispatch({ type: 'HISTORY_FAILED', conversationId: id, failed: true })
    }
  }

  async function retryHistory() {
    const id = state.activeConversationId
    if (id && !state.messages[id]) await loadHistory(id)
  }

  async function loadMore(id: string) {
    const msgs = state.messages[id] ?? []
    const oldest = msgs[0]
    if (!oldest) return
    const data: { messages: Message[]; hasMore: boolean } = await api
      .get(`/conversations/${id}/messages?before=${oldest.cursor}`)
      .then((r) => r.json())
    dispatch({ type: 'PREPEND_MESSAGES', conversationId: id, messages: data.messages, hasMore: data.hasMore })
  }

  async function togglePendingUser(u: UserSummary) {
    const exists = state.pendingUsers.some((p) => p.id === u.id)
    const newPending = exists ? state.pendingUsers.filter((p) => p.id !== u.id) : [...state.pendingUsers, u]

    dispatch({ type: 'TOGGLE_PENDING_USER', user: u })

    if (newPending.length === 0) {
      dispatch({ type: 'PREVIEW_CONVERSATION', conversationId: null })
      return
    }

    const match = state.conversations.find(
      (c) =>
        c.participants.length === newPending.length &&
        newPending.every((pu) => c.participants.some((p) => p.id === pu.id))
    )

    dispatch({ type: 'PREVIEW_CONVERSATION', conversationId: match?.id ?? null })

    if (match && !state.messages[match.id]) {
      const data: { messages: Message[]; hasMore: boolean } = await api
        .get(`/conversations/${match.id}/messages`)
        .then((r) => r.json())
      dispatch({ type: 'SET_MESSAGES', conversationId: match.id, messages: data.messages, hasMore: data.hasMore })
    }
  }

  // One request per list at a time. A failed page request is dropped: the
  // list's sentinel asks again the next time it scrolls into view.
  const loadingMoreRef = useRef({ conversations: false, users: false })

  async function loadMoreConversations() {
    const cursor = state.conversationsCursor
    if (!cursor || loadingMoreRef.current.conversations) return
    loadingMoreRef.current.conversations = true
    try {
      const page: ConversationPage = await api
        .get(`/conversations?cursor=${encodeURIComponent(cursor)}`)
        .then((r) => r.json())
      dispatch({ type: 'APPEND_CONVERSATIONS', conversations: page.conversations, nextCursor: page.nextCursor })
    } catch {
      // see above
    } finally {
      loadingMoreRef.current.conversations = false
    }
  }

  async function loadMoreUsers() {
    const cursor = state.usersCursor
    if (!cursor || loadingMoreRef.current.users) return
    loadingMoreRef.current.users = true
    try {
      const page: UserPage = await api.get(`/users?cursor=${encodeURIComponent(cursor)}`).then((r) => r.json())
      dispatch({ type: 'APPEND_USERS', users: page.users, nextCursor: page.nextCursor })
    } catch {
      // see above
    } finally {
      loadingMoreRef.current.users = false
    }
  }

  async function handleToggleUserList() {
    if (!state.showUserList && state.users.length === 0) {
      const page: UserPage = await api.get('/users').then((r) => r.json())
      dispatch({ type: 'SET_USERS', users: page.users, nextCursor: page.nextCursor })
    }
    dispatch({ type: 'TOGGLE_USER_LIST' })
  }

  // Resolves to whether the message was sent, so the input can keep it if not.
  // `onConversation` is told the conversation a message to picked people went to.
  async function sendMessage(body: string, onConversation?: (id: string) => void): Promise<boolean> {
    if (state.pendingUsers.length > 0) {
      // Don't create a conversation we couldn't then write to.
      if (!socket.isOpen()) return false
      let conversation: Conversation
      let res: Response
      try {
        res = await api.post('/conversations', { participantIds: state.pendingUsers.map((u) => u.id) })
        conversation = await res.json()
      } catch {
        return false
      }
      knownConversationIdsRef.current.add(conversation.id)
      if (!state.messages[conversation.id]) {
        if (res.status === 201) {
          // Brand new: start loaded and empty so the first message can be added.
          dispatch({ type: 'SET_MESSAGES', conversationId: conversation.id, messages: [], hasMore: false })
        } else {
          // Already existed, but this client hadn't loaded its history.
          await fetchMessages(conversation.id)
        }
      }
      dispatch({ type: 'UPSERT_CONVERSATION', conversation })
      onConversation?.(conversation.id)
      activeConvRef.current = conversation.id
      setActiveConversationId(conversation.id)
      // The server echoes the sender's own message back, so it arrives via message:new.
      return socket.sendMessage(conversation.id, body)
    }
    const id = state.activeConversationId
    if (!id) return false
    return socket.sendMessage(id, body)
  }

  const activeMessages = state.activeConversationId ? (state.messages[state.activeConversationId] ?? null) : null

  const activeHasMore = state.activeConversationId ? (state.hasMore[state.activeConversationId] ?? false) : false

  const activeConversation = state.conversations.find((c) => c.id === state.activeConversationId)

  const activeHistoryFailed = state.activeConversationId
    ? (state.historyFailed[state.activeConversationId] ?? false)
    : false

  return {
    state,
    activeMessages,
    activeHistoryFailed,
    activeHasMore,
    activeConversation,
    pendingUsers: state.pendingUsers,
    selectConversation,
    retryHistory,
    loadMore,
    togglePendingUser,
    handleToggleUserList,
    closeConversation,
    sendMessage,
    loadMoreConversations,
    loadMoreUsers,
  }
}
