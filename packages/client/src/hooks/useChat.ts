import { useEffect, useReducer, useRef } from 'react'
import type { Conversation, Message, UserSummary } from '@chatter/shared'
import { useAuth } from '../context/auth.js'
import { useSocket } from '../context/socket.js'
import { api } from '../lib/api.js'
import { socket } from '../lib/socket.js'

interface State {
  conversations: Conversation[]
  messages: Record<string, Message[]>
  // Live messages that arrived for a conversation whose history hasn't loaded
  // yet. They're merged in (by id) when it does, so neither the live message
  // nor the fetched history can overwrite the other.
  buffered: Record<string, Message[]>
  hasMore: Record<string, boolean>
  // Conversations whose history fetch failed, so the page can offer a retry
  // instead of spinning forever.
  historyFailed: Record<string, boolean>
  users: UserSummary[]
  activeConversationId: string | null
  savedConversationId: string | null
  pendingUsers: UserSummary[]
  showUserList: boolean
  loaded: boolean
}

type Action =
  | { type: 'SET_CONVERSATIONS'; conversations: Conversation[] }
  | { type: 'SET_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean }
  | { type: 'PREPEND_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean }
  | { type: 'APPEND_MESSAGE'; message: Message }
  | { type: 'HISTORY_FAILED'; conversationId: string; failed: boolean }
  | { type: 'SET_USERS'; users: UserSummary[] }
  | { type: 'SET_ACTIVE'; conversationId: string }
  | { type: 'UPSERT_CONVERSATION'; conversation: Conversation }
  | { type: 'TOGGLE_USER_LIST' }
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
    case 'SET_CONVERSATIONS':
      return { ...state, conversations: [...action.conversations].sort(byLatestMessage), loaded: true }
    case 'SET_MESSAGES': {
      // Fold in anything that arrived live while the history was loading,
      // without duplicating what the history already contains.
      const buffered = state.buffered[action.conversationId] ?? []
      const known = new Set(action.messages.map(m => m.id))
      const merged = [...action.messages, ...buffered.filter(m => !known.has(m.id))].sort(byCursor)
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
      // Only extend a history that has been loaded. For a conversation whose
      // messages haven't been fetched, a live message must not create a
      // one-message list: opening it later would skip the fetch (it looks
      // loaded) and show only that message. It's buffered instead, and merged
      // in when the history arrives. Its preview still updates below.
      const loaded = state.messages[action.message.conversationId]
      const pending = state.buffered[action.message.conversationId] ?? []
      if ((loaded ?? pending).some(m => m.id === action.message.id)) return state
      const updated = state.conversations.map(c =>
        c.id === action.message.conversationId
          ? { ...c, latestMessage: { body: action.message.body, senderId: action.message.senderId, createdAt: action.message.createdAt } }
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
      return { ...state, users: action.users }
    case 'SET_ACTIVE':
      return { ...state, activeConversationId: action.conversationId, showUserList: false, pendingUsers: [], savedConversationId: null }
    case 'UPSERT_CONVERSATION': {
      const exists = state.conversations.some(c => c.id === action.conversation.id)
      const conversations = exists
        ? state.conversations
        : [...state.conversations, action.conversation].sort(byLatestMessage)
      return { ...state, conversations, activeConversationId: action.conversation.id, showUserList: false, pendingUsers: [], savedConversationId: null }
    }
    case 'TOGGLE_USER_LIST':
      if (!state.showUserList) {
        // entering user list: save current selection and clear it
        return { ...state, showUserList: true, pendingUsers: [], savedConversationId: state.activeConversationId, activeConversationId: null }
      } else {
        // leaving user list: always restore the saved selection
        return { ...state, showUserList: false, pendingUsers: [], activeConversationId: state.savedConversationId, savedConversationId: null }
      }
    case 'TOGGLE_PENDING_USER': {
      const exists = state.pendingUsers.some(u => u.id === action.user.id)
      return {
        ...state,
        pendingUsers: exists
          ? state.pendingUsers.filter(u => u.id !== action.user.id)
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
        conversations: state.conversations.map(c =>
          c.id === action.conversationId ? { ...c, unread: true } : c
        ),
      }
    case 'MARK_READ':
      return {
        ...state,
        conversations: state.conversations.map(c =>
          c.id === action.conversationId ? { ...c, unread: false } : c
        ),
      }
    default:
      return state
  }
}

const initialState: State = {
  conversations: [],
  messages: {},
  buffered: {},
  hasMore: {},
  historyFailed: {},
  users: [],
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
  const userRef = useRef(user)
  // Ids of the conversations in state, readable from the socket handler below
  // (which is set up once and would otherwise see a stale list).
  const knownConversationIdsRef = useRef(new Set<string>())

  useEffect(() => {
    knownConversationIdsRef.current = new Set(state.conversations.map(c => c.id))
  }, [state.conversations])

  useEffect(() => {
    userRef.current = user
  }, [user])

  // Auto-select the first conversation once on initial load. The ref prevents
  // re-selection after the user manually navigates away. The effect re-runs on
  // every conversations update but the ref guards make the body a no-op after
  // the first selection fires.
  useEffect(() => {
    if (!hasAutoSelectedRef.current && state.conversations.length > 0 && state.activeConversationId === null) {
      hasAutoSelectedRef.current = true
      selectConversation(state.conversations[0].id)
    }
  // selectConversation is stable across renders given the same dispatch/refs
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.conversations])

  useEffect(() => {
    api.get('/conversations')
      .then(r => r.json())
      .then((conversations: Conversation[]) => dispatch({ type: 'SET_CONVERSATIONS', conversations }))

    function refetchConversations() {
      api.get('/conversations')
        .then(r => r.json())
        .then((conversations: Conversation[]) => dispatch({ type: 'SET_CONVERSATIONS', conversations }))
    }

    // Re-fetch on reconnect so conversations created while disconnected become visible.
    socket.on('reconnect', refetchConversations)

    function onMessageNew(message: Message) {
      // A conversation someone started after we loaded: the server joined this
      // socket to it when it was created, so its messages reach us live, but
      // the conversation itself isn't in our list yet. Fetch the list (which
      // includes it and its latest message). Its history loads when opened.
      if (!knownConversationIdsRef.current.has(message.conversationId)) {
        api.get('/conversations')
          .then(r => r.json())
          .then((conversations: Conversation[]) => {
            dispatch({ type: 'SET_CONVERSATIONS', conversations })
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
  // Intentionally runs once on mount; setActiveConversationId is stable
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function fetchMessages(id: string) {
    const data: { messages: Message[]; hasMore: boolean } = await api
      .get(`/conversations/${id}/messages`)
      .then(r => r.json())
    dispatch({ type: 'SET_MESSAGES', conversationId: id, messages: data.messages, hasMore: data.hasMore })
  }

  async function selectConversation(id: string) {
    // Select first, then fetch: the page shows its loading spinner until the
    // history arrives, instead of leaving the previous view up as if the click
    // did nothing. Live messages that land meanwhile are buffered and merged
    // (see SET_MESSAGES), which is what makes this safe. It also means a slow
    // response for a conversation you've since left can't switch you back.
    dispatch({ type: 'SET_ACTIVE', conversationId: id })
    dispatch({ type: 'MARK_READ', conversationId: id })
    activeConvRef.current = id
    setActiveConversationId(id)
    api.patch(`/conversations/${id}/read`)
    if (!state.messages[id]) {
      await loadHistory(id)
    }
  }

  // A failed fetch is shown as an error with a retry (see retryHistory), not
  // left as a spinner that never ends.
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
      .then(r => r.json())
    dispatch({ type: 'PREPEND_MESSAGES', conversationId: id, messages: data.messages, hasMore: data.hasMore })
  }

  async function togglePendingUser(u: UserSummary) {
    const exists = state.pendingUsers.some(p => p.id === u.id)
    const newPending = exists
      ? state.pendingUsers.filter(p => p.id !== u.id)
      : [...state.pendingUsers, u]

    dispatch({ type: 'TOGGLE_PENDING_USER', user: u })

    if (newPending.length === 0) {
      dispatch({ type: 'PREVIEW_CONVERSATION', conversationId: null })
      return
    }

    const match = state.conversations.find(c =>
      c.participants.length === newPending.length &&
      newPending.every(pu => c.participants.some(p => p.id === pu.id))
    )

    dispatch({ type: 'PREVIEW_CONVERSATION', conversationId: match?.id ?? null })

    if (match && !state.messages[match.id]) {
      const data: { messages: Message[]; hasMore: boolean } = await api
        .get(`/conversations/${match.id}/messages`)
        .then(r => r.json())
      dispatch({ type: 'SET_MESSAGES', conversationId: match.id, messages: data.messages, hasMore: data.hasMore })
    }
  }

  async function handleToggleUserList() {
    if (!state.showUserList && state.users.length === 0) {
      const users: UserSummary[] = await api.get('/users').then(r => r.json())
      dispatch({ type: 'SET_USERS', users })
    }
    dispatch({ type: 'TOGGLE_USER_LIST' })
  }

  async function sendMessage(body: string) {
    if (state.pendingUsers.length > 0) {
      const res = await api.post('/conversations', { participantIds: state.pendingUsers.map(u => u.id) })
      const conversation: Conversation = await res.json()
      knownConversationIdsRef.current.add(conversation.id)
      if (!state.messages[conversation.id]) {
        if (res.status === 201) {
          // Brand new: nothing to fetch, and the thread must start loaded (and
          // empty) so the first message can be added to it.
          dispatch({ type: 'SET_MESSAGES', conversationId: conversation.id, messages: [], hasMore: false })
        } else {
          // Already existed, but this client hadn't loaded its history.
          await fetchMessages(conversation.id)
        }
      }
      dispatch({ type: 'UPSERT_CONVERSATION', conversation })
      activeConvRef.current = conversation.id
      setActiveConversationId(conversation.id)
      // The socket hasn't joined this brand-new conversation's room (it only
      // joins rooms that existed when it connected) — the server always
      // echoes the sender's own message back regardless, so it still arrives
      // through the normal message:new handler above like any other send.
      socket.sendMessage(conversation.id, body)
      return
    }
    const id = state.activeConversationId
    if (!id) return
    socket.sendMessage(id, body)
  }

  const activeMessages = state.activeConversationId
    ? (state.messages[state.activeConversationId] ?? null)
    : null

  const activeHasMore = state.activeConversationId
    ? (state.hasMore[state.activeConversationId] ?? false)
    : false

  const activeConversation = state.conversations.find(c => c.id === state.activeConversationId)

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
    sendMessage,
  }
}
