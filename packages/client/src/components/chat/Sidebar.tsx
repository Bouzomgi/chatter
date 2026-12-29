import { useEffect, useRef } from 'react'
import type { Conversation, UserSummary } from '@chatter/shared'
import ConversationItem from './ConversationItem.js'
import LoadMoreSentinel from './LoadMoreSentinel.js'
import UserItem from './UserItem.js'

interface Props {
  conversations: Conversation[]
  users: UserSummary[]
  activeConversationId: string | null
  showUserList: boolean
  pendingUserIds: Set<string>
  hasMoreConversations: boolean
  hasMoreUsers: boolean
  onSelectConversation: (id: string) => void
  onTogglePendingUser: (user: UserSummary) => void
  onToggleUserList: () => void
  onStartMessage: () => void
  hiddenOnPhone: boolean
  onLoadMoreConversations: () => void
  onLoadMoreUsers: () => void
  loaded: boolean
  listFailed: boolean
  onRetryConversations: () => void
  usersLoading: boolean
  usersFailed: boolean
  onRetryUsers: () => void
}

export default function Sidebar({
  conversations,
  users,
  activeConversationId,
  showUserList,
  pendingUserIds,
  hasMoreConversations,
  hasMoreUsers,
  onSelectConversation,
  onTogglePendingUser,
  onToggleUserList,
  onStartMessage,
  hiddenOnPhone,
  onLoadMoreConversations,
  onLoadMoreUsers,
  loaded,
  listFailed,
  onRetryConversations,
  usersLoading,
  usersFailed,
  onRetryUsers,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null)

  // People may arrive after the list opens.
  const hasUsers = users.length > 0

  useEffect(() => {
    if (showUserList) {
      const first = listRef.current?.querySelector<HTMLElement>('[tabindex="0"]')
      first?.focus()
    }
  }, [showUserList, hasUsers])

  return (
    <div
      data-testid="sidebar"
      className={`${hiddenOnPhone ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col border-r border-white bg-[#e0d0c180] md:w-[38%] md:max-w-[350px]`}
    >
      <div ref={listRef} className="flex-1 overflow-y-auto overflow-x-hidden">
        {showUserList && (
          <div className="px-4 pt-4 pb-2 text-[13px] font-semibold text-gray-600 uppercase tracking-widest border-b-2 border-white">
            Start a New Chat
          </div>
        )}
        {showUserList
          ? users.map((u) => (
              <UserItem
                key={u.id}
                user={u}
                selected={pendingUserIds.has(u.id)}
                onClick={() => onTogglePendingUser(u)}
              />
            ))
          : conversations.map((c) => (
              <ConversationItem
                key={c.id}
                conversation={c}
                isActive={c.id === activeConversationId}
                onClick={() => onSelectConversation(c.id)}
              />
            ))}
        {showUserList ? (
          usersFailed ? (
            <LoadFailed what="people" onRetry={onRetryUsers} />
          ) : usersLoading ? (
            <Note>Loading…</Note>
          ) : users.length === 0 ? (
            <Note>There's nobody else here yet.</Note>
          ) : null
        ) : listFailed && !loaded ? (
          <LoadFailed what="conversations" onRetry={onRetryConversations} />
        ) : !loaded ? (
          <Note>Loading…</Note>
        ) : conversations.length === 0 ? (
          <Note>No conversations yet. Press chat! to start one.</Note>
        ) : null}
        {showUserList
          ? hasMoreUsers && <LoadMoreSentinel loaded={users.length} onVisible={onLoadMoreUsers} />
          : hasMoreConversations && (
              <LoadMoreSentinel loaded={conversations.length} onVisible={onLoadMoreConversations} />
            )}
      </div>
      <div className="flex h-[63px] shrink-0 border-t border-white">
        <button
          data-testid="sidebar-toggle"
          aria-label={showUserList ? 'Back to conversations' : 'Start a new chat'}
          onClick={onToggleUserList}
          className="flex-1 text-[22px] font-normal hover:bg-[#e0d0c1cc] cursor-pointer bg-transparent"
        >
          {showUserList ? 'back' : 'chat!'}
        </button>
        {/* Phones don't show the message box beside the list, so there's a step to reach it. */}
        {showUserList && pendingUserIds.size > 0 && (
          <button
            onClick={onStartMessage}
            className="flex-1 cursor-pointer bg-[#00a676] text-[22px] text-white md:hidden"
          >
            next
          </button>
        )}
      </div>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-6 text-center text-balance text-[15px] text-gray-500">{children}</div>
}

function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-6 text-center text-[15px]">
      <span>Could not load {what}</span>
      <button
        type="button"
        onClick={onRetry}
        className="px-4 py-1 rounded-full bg-[#00a676] text-white cursor-pointer border-none"
      >
        Retry
      </button>
    </div>
  )
}
