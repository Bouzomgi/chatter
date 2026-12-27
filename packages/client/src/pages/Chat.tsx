import { useEffect, useRef } from 'react'
import { matchPath, useLocation, useNavigate } from 'react-router-dom'
import { formatParticipantNames } from '../lib/formatParticipantNames.js'
import { useAuth } from '../context/auth.js'
import { useSocket } from '../context/socket.js'
import { useChat } from '../hooks/useChat.js'
import { usePresence } from '../hooks/usePresence.js'
import { useIsWide } from '../lib/useIsWide.js'
import Sidebar from '../components/chat/Sidebar.js'
import MessageThread from '../components/chat/MessageThread.js'
import MessageInput from '../components/chat/MessageInput.js'

export default function Chat() {
  const { user } = useAuth()
  const { socketConnected } = useSocket()
  const onlineUserIds = usePresence()
  const {
    state,
    activeMessages,
    activeHistoryFailed,
    activeHasMore,
    activeConversation,
    pendingUsers,
    selectConversation,
    retryHistory,
    loadMore,
    togglePendingUser,
    openUserList,
    closeConversation,
    sendMessage,
    loadMoreConversations,
    loadMoreUsers,
  } = useChat()

  // The URL says what's open, so the browser's back button and a reload both
  // work: /chat/:id is a conversation, /new the people picker, and on phones
  // /new/message writes the first message to the people picked.
  const navigate = useNavigate()
  const { pathname, state: navState } = useLocation()
  const isWide = useIsWide()
  const chatId = matchPath('/chat/:id', pathname)?.params.id ?? null
  const picking = pathname === '/new' || pathname === '/new/message'
  const composing = pathname === '/new/message'
  // Phones show one of the list and the conversation; wider screens show both.
  const paneOpen = chatId !== null || composing
  const lastOpenRef = useRef<string | null>(null)

  useEffect(() => {
    if (chatId) {
      lastOpenRef.current = chatId
      if (state.activeConversationId !== chatId) selectConversation(chatId)
    } else if (pathname === '/new') {
      if (!state.showUserList) openUserList()
    } else if (pathname === '/') {
      closeConversation()
    }
    // Only a navigation changes what's open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  // With room for both columns, don't leave the right one empty.
  useEffect(() => {
    if (!isWide || pathname !== '/' || state.conversations.length === 0) return
    const last = state.conversations.find((c) => c.id === lastOpenRef.current)
    navigate(`/chat/${(last ?? state.conversations[0]).id}`, { replace: true })
  }, [isWide, pathname, state.conversations, navigate])

  // A reload or a link can name a conversation on a later page of the list, or
  // one that isn't the user's.
  useEffect(() => {
    if (!chatId || !state.loaded || state.conversations.some((c) => c.id === chatId)) return
    if (state.conversationsCursor) loadMoreConversations()
    else navigate('/', { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, state.loaded, state.conversations, state.conversationsCursor])

  // The picked people don't survive a reload.
  useEffect(() => {
    if (composing && pendingUsers.length === 0 && !state.activeConversationId) navigate('/new', { replace: true })
  }, [composing, pendingUsers.length, state.activeConversationId, navigate])

  // `fromApp` marks history entries with one of ours behind them.
  function goBack() {
    if (navState?.fromApp) navigate(-1)
    else navigate('/', { replace: true })
  }

  async function send(body: string) {
    const startedId = await sendMessage(body)
    if (startedId) navigate(`/chat/${startedId}`, { replace: true, state: navState })
  }

  const participants = activeConversation?.participants ?? pendingUsers
  const displayName = formatParticipantNames(participants.map((p) => p.username))
  const anyOnline = activeConversation?.participants.some((p) => onlineUserIds.has(p.id)) ?? false

  return (
    <div className="flex h-full w-full" data-socket-connected={socketConnected ? 'true' : 'false'}>
      <Sidebar
        conversations={state.conversations}
        users={state.users}
        activeConversationId={state.activeConversationId}
        showUserList={state.showUserList}
        pendingUserIds={new Set(pendingUsers.map((u) => u.id))}
        onSelectConversation={(id) => {
          if (id !== chatId) navigate(`/chat/${id}`, { state: { fromApp: true } })
        }}
        onTogglePendingUser={togglePendingUser}
        hasMoreConversations={state.conversationsCursor !== null}
        hasMoreUsers={state.usersCursor !== null}
        onToggleUserList={() => (picking ? goBack() : navigate('/new', { state: { fromApp: true } }))}
        // Replaces the picker, so back from the sent conversation reaches the list.
        onStartMessage={() => navigate('/new/message', { replace: true, state: navState })}
        hiddenOnPhone={paneOpen}
        onLoadMoreConversations={loadMoreConversations}
        onLoadMoreUsers={loadMoreUsers}
      />

      <div className={`${paneOpen ? 'flex' : 'hidden md:flex'} flex-1 flex-col overflow-hidden`}>
        {state.showUserList && pendingUsers.length === 0 ? (
          <div className="flex-1 flex items-center justify-center px-4 text-center text-balance text-gray-400 text-[15px]">
            Select one or more people to start a conversation
          </div>
        ) : participants.length > 0 ? (
          <>
            <div className="h-[60px] shrink-0 flex items-center gap-2 px-1 md:px-6 border-b-2 border-gray-300 w-[93%] mx-auto">
              <button
                type="button"
                aria-label="Back"
                onClick={() => (composing ? navigate('/new', { replace: true, state: navState }) : goBack())}
                className="h-11 w-11 shrink-0 cursor-pointer text-[32px] leading-none md:hidden"
              >
                ‹
              </button>
              <span className="min-w-0 flex-1 truncate text-[18px] font-semibold">{displayName}</span>
              {activeConversation && !state.showUserList && anyOnline && (
                <span className="text-[13px] text-[#00a676]">Online</span>
              )}
            </div>
            {activeConversation ? (
              activeMessages === null && activeHistoryFailed ? (
                <div
                  data-testid="messages-error"
                  role="alert"
                  className="flex-1 flex flex-col items-center justify-center gap-3 px-4 text-center text-[18px]"
                >
                  <span>Could not load messages</span>
                  <button
                    type="button"
                    onClick={retryHistory}
                    className="px-4 py-1 rounded-full bg-[#00a676] text-white cursor-pointer border-none"
                  >
                    Retry
                  </button>
                </div>
              ) : activeMessages === null ? (
                <div data-testid="messages-loading" className="flex-1 flex items-center justify-center">
                  <div className="w-6 h-6 rounded-full border-2 border-gray-300 border-t-[#00a676] animate-spin" />
                </div>
              ) : (
                <MessageThread
                  messages={activeMessages}
                  currentUserId={user!.id}
                  participants={activeConversation?.participants}
                  hasMore={activeHasMore}
                  onLoadMore={() => loadMore(state.activeConversationId!)}
                />
              )
            ) : (
              <MessageThread messages={[]} currentUserId={user!.id} />
            )}
            <MessageInput onSend={send} />
          </>
        ) : state.loaded ? (
          <div className="flex-1 flex items-center justify-center px-4 text-center text-balance text-gray-400 text-[18px]">
            select a conversation
          </div>
        ) : null}
      </div>
    </div>
  )
}
