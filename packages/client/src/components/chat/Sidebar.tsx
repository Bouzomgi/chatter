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
  onLoadMoreConversations: () => void
  onLoadMoreUsers: () => void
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
  onLoadMoreConversations,
  onLoadMoreUsers,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (showUserList) {
      const first = listRef.current?.querySelector<HTMLElement>('[tabindex="0"]')
      first?.focus()
    }
  }, [showUserList])

  return (
    <div
      data-testid="sidebar"
      className="flex w-[38%] max-w-[350px] shrink-0 flex-col bg-[#e0d0c180] border-r border-white"
    >
      <div ref={listRef} className="flex-1 overflow-y-auto overflow-x-hidden">
        {showUserList && (
          <div className="px-4 pt-4 pb-2 text-[13px] font-semibold text-gray-400 uppercase tracking-widest border-b-2 border-white">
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
        {showUserList
          ? hasMoreUsers && <LoadMoreSentinel loaded={users.length} onVisible={onLoadMoreUsers} />
          : hasMoreConversations && (
              <LoadMoreSentinel loaded={conversations.length} onVisible={onLoadMoreConversations} />
            )}
      </div>
      <button
        data-testid="sidebar-toggle"
        aria-label={showUserList ? 'Back to conversations' : 'Start a new chat'}
        onClick={onToggleUserList}
        className="h-[63px] shrink-0 text-[22px] font-normal hover:bg-[#e0d0c1cc] border-t border-white cursor-pointer bg-transparent"
      >
        {showUserList ? 'back' : 'chat!'}
      </button>
    </div>
  )
}
