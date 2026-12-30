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
  // The first page of the list, or of people, couldn't be fetched.
  listFailed: boolean
  usersLoading: boolean
  usersFailed: boolean
  // Why the last message to picked people couldn't start a conversation.
  createError: string | null
}

type Action =
  | { type: 'SET_CONVERSATIONS'; conversations: Conversation[]; nextCursor: string | null }
  | { type: 'APPEND_CONVERSATIONS'; conversations: Conversation[]; nextCursor: string | null }
  | { type: 'SET_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean }
  | { type: 'PREPEND_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean }
  | { type: 'APPEND_MESSAGE'; message: Message }
  | { type: 'DROP_HISTORIES'; keep: string[] }
  | { type: 'REFRESH_MESSAGES'; conversationId: string; messages: Message[]; hasMore: boolean; seen: Set<string> }
  | { type: 'HISTORY_FAILED'; conversationId: string; failed: boolean }
  | { type: 'LIST_FAILED'; failed: boolean }
  | { type: 'USERS_LOADING' }
  | { type: 'USERS_FAILED' }
  | { type: 'CREATE_FAILED'; error: string | null }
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

const CREATE_FAILED = "couldn't start the conversation, press enter to retry"
const TOO_MANY_CONVERSATIONS = "you've started too many new conversations today"
const LIST_RETRY_MS = 1000

function byCursor(a: Message, b: Message) {
  return a.cursor < b.cursor ? -1 : a.cursor > b.cursor ? 1 : 0
}

function byLatestMessage(a: Conversation, b: Conversation) {
  const aTime = a.latestMessage?.createdAt ?? a.createdAt
  const bTime = b.latestMessage?.createdAt ?? b.createdAt
  return new Date(bTime).getTime() - new Date(aTime).getTime()
}

function only<T>(record: Record<string, T>, keys: string[]): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => keys.includes(key)))
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    // The first page, fetched on load and again when the socket connects or when an unknown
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
        listFailed: false,
      }
    }
    case 'LIST_FAILED':
      return { ...state, listFailed: action.failed }
    case 'USERS_LOADING':
      return { ...state, usersLoading: true, usersFailed: false }
    case 'USERS_FAILED':
      return { ...state, usersLoading: false, usersFailed: true }
    case 'CREATE_FAILED':
      return { ...state, createError: action.error }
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
      // Also what's already loaded: of two fetches for one conversation, the
      // later response can be the older one, and a live message may sit between.
      const held = [...(state.messages[action.conversationId] ?? []), ...(state.buffered[action.conversationId] ?? [])]
      const known = new Set(action.messages.map((m) => m.id))
      const merged = [...action.messages, ...held.filter((m) => !known.has(m.id))].sort(byCursor)
      const { [action.conversationId]: _drained, ...stillBuffered } = state.buffered
      return {
        ...state,
        messages: { ...state.messages, [action.conversationId]: merged },
        buffered: stillBuffered,
        hasMore: { ...state.hasMore, [action.conversationId]: action.hasMore },
      }
    }
    // Once the socket connects: a cached history may be missing messages, and is only
    // fetched again if it isn't cached.
    // Buffered messages go too: one kept from before would sit ahead of the newest
    // page, and loading older pages from it would skip everything in between.
    case 'DROP_HISTORIES':
      return {
        ...state,
        messages: only(state.messages, action.keep),
        buffered: only(state.buffered, action.keep),
        hasMore: only(state.hasMore, action.keep),
      }
    // The newest page, refetched once the socket connects. `seen` is what was cached
    // before it: if the page reaches none of that, more than a page was missed, so
    // keeping the older messages would leave a hole in the middle.
    case 'REFRESH_MESSAGES': {
      const id = action.conversationId
      const fetched = new Set(action.messages.map((m) => m.id))
      const newest = action.messages[action.messages.length - 1]
      const overlaps = action.messages.some((m) => action.seen.has(m.id))
      const cached = [...(state.messages[id] ?? []), ...(state.buffered[id] ?? [])].filter(
        (m) => !fetched.has(m.id) && (overlaps || !action.hasMore || byCursor(m, newest) > 0)
      )
      const { [id]: _drained, ...stillBuffered } = state.buffered
      return {
        ...state,
        messages: { ...state.messages, [id]: [...cached, ...action.messages].sort(byCursor) },
        buffered: stillBuffered,
        // Older pages already loaded stay, and with them what we knew about older ones.
        hasMore: { ...state.hasMore, [id]: overlaps ? (state.hasMore[id] ?? action.hasMore) : action.hasMore },
        historyFailed: { ...state.historyFailed, [id]: false },
      }
    }
    case 'HISTORY_FAILED':
      return { ...state, historyFailed: { ...state.historyFailed, [action.conversationId]: action.failed } }
    case 'PREPEND_MESSAGES':
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.conversationId]: [
            ...action.messages.filter(
              (m) => !state.messages[action.conversationId]?.some((known) => known.id === m.id)
            ),
            ...(state.messages[action.conversationId] ?? []),
          ],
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
        c.id === action.message.conversationId && (c.latestMessage?.createdAt ?? '') <= action.message.createdAt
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
          ? // Two sends close together can be pushed out of order.
            { ...state.messages, [action.message.conversationId]: [...loaded, action.message].sort(byCursor) }
          : state.messages,
        buffered: loaded
          ? state.buffered
          : { ...state.buffered, [action.message.conversationId]: [...pending, action.message] },
        conversations: updated.sort(byLatestMessage),
      }
    }
    case 'SET_USERS':
      return { ...state, users: action.users, usersCursor: action.nextCursor, usersLoading: false }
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
        createError: null,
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
        createError: null,
      }
    }
    case 'TOGGLE_USER_LIST':
      if (!state.showUserList) {
        return {
          ...state,
          showUserList: true,
          createError: null,
          pendingUsers: [],
          savedConversationId: state.activeConversationId,
          activeConversationId: null,
        }
      } else {
        return {
          ...state,
          showUserList: false,
          createError: null,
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
        createError: null,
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
  listFailed: false,
  usersLoading: false,
  usersFailed: false,
  createError: null,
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
  // The same goes for these two. shownConvRef is what's on screen: unlike activeConvRef, it
  // follows the people list's preview, and is nothing while that list is open with nobody picked.
  const messagesRef = useRef(state.messages)
  const shownConvRef = useRef(state.activeConversationId)

  // How many times the socket has connected. A history asked for before the
  // latest one may be missing what was sent while disconnected.
  const connectCountRef = useRef(0)
  // Whether that conversation can be seen: the page says (see setThreadVisible).
  const threadVisibleRef = useRef(true)

  useEffect(() => {
    messagesRef.current = state.messages
    shownConvRef.current = state.activeConversationId
  }, [state.messages, state.activeConversationId])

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
      // Someone picking people mustn't have the list close on them.
      !state.showUserList &&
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
          return page
        })
    }

    // Later refetches can fail quietly, since the list is already there.
    function loadFirstPage() {
      dispatch({ type: 'LIST_FAILED', failed: false })
      fetchFirstPage().catch(() => dispatch({ type: 'LIST_FAILED', failed: true }))
    }
    loadFirstPageRef.current = loadFirstPage
    loadFirstPage()

    async function refreshHistory(id: string) {
      const seen = new Set((messagesRef.current[id] ?? []).map((m) => m.id))
      try {
        const data: { messages: Message[]; hasMore: boolean } = await api
          .get(`/conversations/${id}/messages`)
          .then((r) => r.json())
        dispatch({ type: 'REFRESH_MESSAGES', conversationId: id, ...data, seen })
      } catch {
        // Drop the stale copy, so the page offers a retry instead of hiding the gap.
        dispatch({ type: 'DROP_HISTORIES', keep: Object.keys(messagesRef.current).filter((key) => key !== id) })
        dispatch({ type: 'HISTORY_FAILED', conversationId: id, failed: true })
      }
    }

    // Nothing sent while we weren't connected was pushed to us, so fetch it.
    async function catchUp() {
      connectCountRef.current += 1
      const open = [...new Set([activeConvRef.current, shownConvRef.current])].filter((id) => id !== null)
      dispatch({ type: 'DROP_HISTORIES', keep: open })
      // A list that can't be refetched is left as it was.
      const [page] = await Promise.all([fetchFirstPage().catch(() => null), ...open.map(refreshHistory)])
      const id = activeConvRef.current
      if (
        id &&
        id === shownConvRef.current &&
        threadVisibleRef.current &&
        page?.conversations.find((c) => c.id === id)?.unread
      ) {
        dispatch({ type: 'MARK_READ', conversationId: id })
        api.patch(`/conversations/${id}/read`)
      }
    }

    // On the first connection too: a message can arrive after the fetches above
    // and before the socket has joined.
    socket.on('connect', catchUp)

    function onMessageNew(message: Message) {
      // A conversation started after we loaded: the server joined this socket to
      // it, so its messages arrive live, but it isn't in our list yet.
      if (!knownConversationIdsRef.current.has(message.conversationId)) {
        const listed = (page: ConversationPage) => page.conversations.some((c) => c.id === message.conversationId)
        // The list is read from an index that can lag the push, so look twice.
        fetchFirstPage()
          .then(async (page) => {
            if (!listed(page)) {
              await new Promise((resolve) => setTimeout(resolve, LIST_RETRY_MS))
              await fetchFirstPage()
            }
            if (
              message.senderId !== userRef.current!.id &&
              !(message.conversationId === shownConvRef.current && threadVisibleRef.current)
            ) {
              dispatch({ type: 'MARK_UNREAD', conversationId: message.conversationId })
            }
          })
          // It stays unlisted, so its next message asks again.
          .catch(() => {})
        return
      }
      dispatch({ type: 'APPEND_MESSAGE', message })
      if (message.conversationId === shownConvRef.current && threadVisibleRef.current) {
        api.patch(`/conversations/${message.conversationId}/read`)
      } else if (message.senderId !== userRef.current!.id) {
        dispatch({ type: 'MARK_UNREAD', conversationId: message.conversationId })
      }
    }

    socket.on('message:new', onMessageNew)

    return () => {
      socket.off('message:new', onMessageNew)
      socket.off('connect', catchUp)
      setActiveConversationId(null)
    }
    // Runs once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadFirstPageRef = useRef(() => {})

  async function fetchMessages(id: string): Promise<void> {
    const connectCount = connectCountRef.current
    const data: { messages: Message[]; hasMore: boolean } = await api
      .get(`/conversations/${id}/messages`)
      .then((r) => r.json())
    if (connectCount !== connectCountRef.current) return fetchMessages(id)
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

  // The thread is hidden behind another page, or behind the list on a phone.
  // What arrives meanwhile stays unread until it's on screen again.
  function setThreadVisible(visible: boolean) {
    threadVisibleRef.current = visible
    const id = shownConvRef.current
    // A thread nobody can see gets the tab title alert like any other.
    setActiveConversationId(visible ? id : null)
    if (visible && id && state.conversations.find((c) => c.id === id)?.unread) {
      dispatch({ type: 'MARK_READ', conversationId: id })
      api.patch(`/conversations/${id}/read`)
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

    if (match && !state.messages[match.id]) await loadHistory(match.id)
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

  async function loadUsers() {
    dispatch({ type: 'USERS_LOADING' })
    try {
      const page: UserPage = await api.get('/users').then((r) => r.json())
      dispatch({ type: 'SET_USERS', users: page.users, nextCursor: page.nextCursor })
    } catch {
      dispatch({ type: 'USERS_FAILED' })
    }
  }

  async function handleToggleUserList() {
    const opening = !state.showUserList
    dispatch({ type: 'TOGGLE_USER_LIST' })
    // Coming back to a conversation that got messages while the list was up.
    const id = state.savedConversationId
    if (!opening && id && state.conversations.find((c) => c.id === id)?.unread) {
      dispatch({ type: 'MARK_READ', conversationId: id })
      api.patch(`/conversations/${id}/read`)
    }
    if (opening && state.users.length === 0 && !state.usersLoading) await loadUsers()
  }

  // Resolves to whether the message was sent, so the input can keep it if not.
  // `onConversation` is told the conversation a message to picked people went to.
  async function sendMessage(body: string, onConversation?: (id: string) => void): Promise<boolean> {
    if (state.pendingUsers.length > 0) {
      // Don't create a conversation we couldn't then write to.
      if (!socket.isOpen()) return false
      dispatch({ type: 'CREATE_FAILED', error: null })
      let conversation: Conversation
      let res: Response
      try {
        res = await api.post('/conversations', { participantIds: state.pendingUsers.map((u) => u.id) })
        conversation = await res.json()
      } catch (err) {
        const limited = err instanceof Error && err.message === 'HTTP 429'
        dispatch({ type: 'CREATE_FAILED', error: limited ? TOO_MANY_CONVERSATIONS : CREATE_FAILED })
        return false
      }
      knownConversationIdsRef.current.add(conversation.id)
      if (!state.messages[conversation.id]) {
        if (res.status === 201) {
          // Brand new: start loaded and empty so the first message can be added.
          dispatch({ type: 'SET_MESSAGES', conversationId: conversation.id, messages: [], hasMore: false })
        } else {
          // Already existed, but this client hadn't loaded its history.
          try {
            await fetchMessages(conversation.id)
          } catch {
            dispatch({ type: 'CREATE_FAILED', error: CREATE_FAILED })
            return false
          }
        }
      }
      dispatch({ type: 'UPSERT_CONVERSATION', conversation })
      // It may be an existing one with messages still unread.
      dispatch({ type: 'MARK_READ', conversationId: conversation.id })
      api.patch(`/conversations/${conversation.id}/read`)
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
    setThreadVisible,
    sendMessage,
    loadMoreConversations,
    loadMoreUsers,
    retryConversations: () => loadFirstPageRef.current(),
    retryUsers: loadUsers,
  }
}
