import { useEffect, useRef, useState } from 'react'
import { formatParticipantNames } from '../lib/formatParticipantNames.js'
import { useAuth } from '../context/auth.js'
import { useSocket } from '../context/socket.js'
import { useIsWide } from '../lib/useIsWide.js'
import { useDocumentVisible } from '../lib/useDocumentVisible.js'
import { useChat } from '../hooks/useChat.js'
import { useDrafts } from '../hooks/useDrafts.js'
import { usePresence } from '../hooks/usePresence.js'
import Sidebar from '../components/chat/Sidebar.js'
import MessageThread from '../components/chat/MessageThread.js'
import MessageInput from '../components/chat/MessageInput.js'

// `visible` is false while another page covers this one (it stays mounted).
export default function Chat({ visible = true }: { visible?: boolean }) {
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
    handleToggleUserList,
    closeConversation,
    setThreadVisible,
    sendMessage,
    loadMoreConversations,
    loadMoreUsers,
    retryConversations,
    retryUsers,
  } = useChat()

  const draftKey = state.activeConversationId ?? 'new'
  const { draft, unsent, setDraft, send } = useDrafts(draftKey, sendMessage)

  // Phones show the list or the conversation, not both. `composing` is the step
  // from picking people to writing to them.
  const [composingChosen, setComposing] = useState(false)
  const composing = composingChosen && state.showUserList && pendingUsers.length > 0
  const paneOpen = composing || (!state.showUserList && state.activeConversationId !== null)

  // A phone swaps the list for the conversation, which would leave focus on
  // something now hidden.
  const isWide = useIsWide()
  const documentVisible = useDocumentVisible()
  const rootRef = useRef<HTMLDivElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const openedRef = useRef<string | null>(null)
  const wasPaneOpenRef = useRef(paneOpen)

  useEffect(() => {
    if (paneOpen) openedRef.current = state.activeConversationId
    if (paneOpen === wasPaneOpenRef.current) return
    wasPaneOpenRef.current = paneOpen
    if (isWide) return
    if (paneOpen) backRef.current?.focus()
    else {
      const opened = rootRef.current?.querySelector<HTMLElement>(`[data-conversation-id="${openedRef.current}"]`)
      ;(opened ?? rootRef.current?.querySelector<HTMLElement>('[data-testid="sidebar-toggle"]'))?.focus()
    }
  }, [paneOpen, isWide, state.activeConversationId])

  const threadVisible = visible && documentVisible && (isWide || paneOpen)
  useEffect(() => {
    setThreadVisible(threadVisible)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadVisible])

  const participants = activeConversation?.participants ?? pendingUsers
  const displayName = formatParticipantNames(participants.map((p) => p.username))
  const anyOnline = activeConversation?.participants.some((p) => onlineUserIds.has(p.id)) ?? false

  return (
    <div ref={rootRef} className="flex h-full w-full" data-socket-connected={socketConnected ? 'true' : 'false'}>
      <Sidebar
        conversations={state.conversations}
        users={state.users}
        activeConversationId={state.activeConversationId}
        showUserList={state.showUserList}
        pendingUserIds={new Set(pendingUsers.map((u) => u.id))}
        onSelectConversation={selectConversation}
        onTogglePendingUser={togglePendingUser}
        hasMoreConversations={state.conversationsCursor !== null}
        hasMoreUsers={state.usersCursor !== null}
        onToggleUserList={() => {
          setComposing(false)
          handleToggleUserList()
        }}
        onStartMessage={() => setComposing(true)}
        hiddenOnPhone={paneOpen}
        onLoadMoreConversations={loadMoreConversations}
        onLoadMoreUsers={loadMoreUsers}
        loaded={state.loaded}
        listFailed={state.listFailed}
        onRetryConversations={retryConversations}
        usersLoading={state.usersLoading}
        usersFailed={state.usersFailed}
        onRetryUsers={retryUsers}
      />

      <div className={`${paneOpen ? 'flex' : 'hidden md:flex'} flex-1 flex-col overflow-hidden`}>
        {state.showUserList && pendingUsers.length === 0 ? (
          <div className="flex-1 flex items-center justify-center px-4 text-center text-balance text-gray-500 text-[15px]">
            Select one or more people to start a conversation
          </div>
        ) : participants.length > 0 ? (
          <>
            <div className="h-[60px] shrink-0 flex items-center gap-2 px-1 md:px-6 border-b-2 border-gray-300 w-[93%] mx-auto">
              <button
                ref={backRef}
                type="button"
                aria-label="Back"
                onClick={() => (composing ? setComposing(false) : closeConversation())}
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
                  <span>could not load messages</span>
                  <button
                    type="button"
                    onClick={retryHistory}
                    className="px-4 py-1 rounded-full bg-[#00a676] text-white cursor-pointer border-none"
                  >
                    retry
                  </button>
                </div>
              ) : activeMessages === null ? (
                <div data-testid="messages-loading" className="flex-1 flex items-center justify-center">
                  <div className="w-6 h-6 rounded-full border-2 border-gray-300 border-t-[#00a676] animate-spin" />
                </div>
              ) : (
                <MessageThread
                  key={state.activeConversationId}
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
            {state.createError && (
              <div role="alert" className="shrink-0 px-4 py-1 text-center text-[13px] text-red-900">
                {state.createError}
              </div>
            )}
            {unsent && (
              <div role="alert" className="shrink-0 px-4 py-1 text-center text-[13px] text-red-900">
                message may not have been sent
              </div>
            )}
            <MessageInput value={draft} onChange={setDraft} onSend={send} connected={socketConnected} />
          </>
        ) : state.loaded ? (
          <div className="flex-1 flex items-center justify-center px-4 text-center text-balance text-gray-500 text-[18px]">
            select a conversation
          </div>
        ) : null}
      </div>
    </div>
  )
}
