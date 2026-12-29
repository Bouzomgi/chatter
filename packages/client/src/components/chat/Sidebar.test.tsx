import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import Sidebar from './Sidebar.js'
import type { Conversation, UserSummary } from '@chatter/shared'

vi.mock('../../lib/avatars.js', () => ({
  getAvatarSrc: (index: number) => `/avatars/${index}.png`,
}))

afterEach(cleanup)

const conversations: Conversation[] = [
  {
    id: 'c1',
    createdAt: '2026-01-01T00:00:00.000Z',
    participants: [{ id: 'u2', username: 'bob', avatarIndex: 1 }],
    latestMessage: { body: 'hey', senderId: 'u2', createdAt: '2026-01-01T00:00:00.000Z' },
    unread: false,
  },
  {
    id: 'c2',
    createdAt: '2026-01-01T00:00:00.000Z',
    participants: [{ id: 'u3', username: 'carol', avatarIndex: 2 }],
    latestMessage: null,
    unread: true,
  },
]

const users: UserSummary[] = [
  { id: 'u4', username: 'dave', avatarIndex: 4 },
  { id: 'u5', username: 'eve', avatarIndex: 5 },
]

const baseProps = {
  conversations,
  users,
  activeConversationId: null,
  showUserList: false,
  pendingUserIds: new Set<string>(),
  hasMoreConversations: false,
  hasMoreUsers: false,
  onLoadMoreConversations: vi.fn(),
  onLoadMoreUsers: vi.fn(),
  onSelectConversation: vi.fn(),
  onTogglePendingUser: vi.fn(),
  onToggleUserList: vi.fn(),
  onStartMessage: vi.fn(),
  hiddenOnPhone: false,
  loaded: true,
  listFailed: false,
  onRetryConversations: vi.fn(),
  usersLoading: false,
  usersFailed: false,
  onRetryUsers: vi.fn(),
}

// jsdom has no IntersectionObserver: this one reports every element as on screen.
class VisibleObserver {
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    this.callback([{ isIntersecting: true }])
  }
  disconnect() {}
}

describe('Sidebar', () => {
  it('renders conversation list when showUserList is false', () => {
    render(<Sidebar {...baseProps} />)
    expect(screen.getAllByTestId('conversation-item')).toHaveLength(2)
    expect(screen.queryAllByTestId('user-item')).toHaveLength(0)
  })

  it('renders user list and header when showUserList is true', () => {
    render(<Sidebar {...baseProps} showUserList={true} />)
    expect(screen.getAllByTestId('user-item')).toHaveLength(2)
    expect(screen.queryAllByTestId('conversation-item')).toHaveLength(0)
    expect(screen.getByText('Start a New Chat')).toBeDefined()
  })

  it('toggle button shows "chat!" in conversation mode', () => {
    render(<Sidebar {...baseProps} />)
    expect(screen.getByTestId('sidebar-toggle').textContent).toBe('chat!')
  })

  it('toggle button shows "back" in user list mode', () => {
    render(<Sidebar {...baseProps} showUserList={true} />)
    expect(screen.getByTestId('sidebar-toggle').textContent).toBe('back')
  })

  it('calls onToggleUserList when toggle button is clicked', () => {
    const onToggleUserList = vi.fn()
    render(<Sidebar {...baseProps} onToggleUserList={onToggleUserList} />)
    fireEvent.click(screen.getByTestId('sidebar-toggle'))
    expect(onToggleUserList).toHaveBeenCalledOnce()
  })

  it('calls onSelectConversation with conversation id when item is clicked', () => {
    const onSelectConversation = vi.fn()
    render(<Sidebar {...baseProps} onSelectConversation={onSelectConversation} />)
    fireEvent.click(screen.getAllByTestId('conversation-item')[0])
    expect(onSelectConversation).toHaveBeenCalledWith('c1')
  })

  it('asks for more conversations when there are more and the end of the list is on screen', () => {
    vi.stubGlobal('IntersectionObserver', VisibleObserver)
    const onLoadMoreConversations = vi.fn()
    const onLoadMoreUsers = vi.fn()
    render(
      <Sidebar
        {...baseProps}
        hasMoreConversations
        hasMoreUsers
        onLoadMoreConversations={onLoadMoreConversations}
        onLoadMoreUsers={onLoadMoreUsers}
      />
    )
    expect(onLoadMoreConversations).toHaveBeenCalled()
    expect(onLoadMoreUsers).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('asks for more users, not conversations, while the user list is open', () => {
    vi.stubGlobal('IntersectionObserver', VisibleObserver)
    const onLoadMoreConversations = vi.fn()
    const onLoadMoreUsers = vi.fn()
    render(
      <Sidebar
        {...baseProps}
        showUserList
        hasMoreConversations
        hasMoreUsers
        onLoadMoreConversations={onLoadMoreConversations}
        onLoadMoreUsers={onLoadMoreUsers}
      />
    )
    expect(onLoadMoreUsers).toHaveBeenCalled()
    expect(onLoadMoreConversations).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('has nothing to load once every page is in', () => {
    render(<Sidebar {...baseProps} />)
    expect(screen.queryByTestId('load-more')).toBeNull()
    cleanup()
    render(<Sidebar {...baseProps} showUserList />)
    expect(screen.queryByTestId('load-more')).toBeNull()
  })

  it('calls onTogglePendingUser with user when user item is clicked', () => {
    const onTogglePendingUser = vi.fn()
    render(<Sidebar {...baseProps} showUserList={true} onTogglePendingUser={onTogglePendingUser} />)
    fireEvent.click(screen.getAllByTestId('user-item')[0])
    expect(onTogglePendingUser).toHaveBeenCalledWith(users[0])
  })
})

describe('Sidebar states', () => {
  it('tells a new user how to start', () => {
    render(<Sidebar {...baseProps} conversations={[]} />)
    expect(screen.getByText('No conversations yet. Press chat! to start one.')).toBeDefined()
  })

  it('shows loading rather than an empty list before the first page', () => {
    render(<Sidebar {...baseProps} conversations={[]} loaded={false} />)
    expect(screen.getByText('Loading…')).toBeDefined()
  })

  it('offers a retry when conversations or people fail to load', () => {
    const onRetryConversations = vi.fn()
    const onRetryUsers = vi.fn()
    const props = { ...baseProps, conversations: [], users: [], onRetryConversations, onRetryUsers }
    const view = render(<Sidebar {...props} loaded={false} listFailed />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetryConversations).toHaveBeenCalled()

    view.rerender(<Sidebar {...props} showUserList usersFailed />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetryUsers).toHaveBeenCalled()
  })
})
