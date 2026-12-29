import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Chat from './Chat.js'

// The page's own rendering: which header, empty state or loading state it
// shows for a given conversation state. The sidebar, thread and input are
// stubbed; useChat runs for real against a fake API.

const bob = { id: 'u2', username: 'bob', avatarIndex: 0 }
const carol = { id: 'u3', username: 'carol', avatarIndex: 1 }
const conversation = {
  id: 'c1',
  createdAt: '2026-01-01T00:00:00.000Z',
  participants: [bob],
  latestMessage: { body: 'hi', senderId: 'u2', createdAt: '2026-01-01T00:00:00.000Z' },
  unread: false,
}

const { mockApi, state } = vi.hoisted(() => ({
  mockApi: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  state: { online: new Set<string>() },
}))

vi.mock('../lib/api.js', () => ({ api: mockApi }))
vi.mock('../context/auth.js', () => ({
  useAuth: () => ({ user: { id: 'u1', username: 'alice', email: 'a', avatarIndex: 0 } }),
}))
vi.mock('../context/socket.js', () => ({
  useSocket: () => ({ socketConnected: true, setActiveConversationId: () => {} }),
}))
vi.mock('../lib/socket.js', () => ({
  socket: { on: vi.fn(), off: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), sendMessage: vi.fn() },
}))
vi.mock('../hooks/usePresence.js', () => ({ usePresence: () => state.online }))

vi.mock('../components/chat/Sidebar.js', () => ({
  default: ({
    onToggleUserList,
    onTogglePendingUser,
    onSelectConversation,
    onStartMessage,
    hiddenOnPhone,
    users,
  }: {
    onSelectConversation: (id: string) => void
    onStartMessage: () => void
    hiddenOnPhone: boolean
    onToggleUserList: () => void
    onTogglePendingUser: (u: unknown) => void
    users: unknown[]
  }) => (
    <div>
      <button onClick={onToggleUserList}>toggle list</button>
      <button onClick={() => users[0] && onTogglePendingUser(users[0])}>pick first user</button>
      <button data-conversation-id="c1" onClick={() => onSelectConversation('c1')}>
        open c1
      </button>
      <button onClick={onStartMessage}>next</button>
      {hiddenOnPhone && <span>list hidden on phones</span>}
    </div>
  ),
}))
vi.mock('../components/chat/MessageThread.js', () => ({ default: () => <div data-testid="thread" /> }))
vi.mock('../components/chat/MessageInput.js', () => ({
  default: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => (
    <input data-testid="input" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

function respondWith(conversations: unknown[], messages: unknown = { messages: [], hasMore: false }) {
  mockApi.get.mockImplementation((path: string) => {
    if (path.includes('/messages')) return Promise.resolve({ json: () => Promise.resolve(messages) })
    if (path === '/users') return Promise.resolve({ json: () => Promise.resolve({ users: [carol], nextCursor: null }) })
    return Promise.resolve({ json: () => Promise.resolve({ conversations, nextCursor: null }) })
  })
  mockApi.patch.mockResolvedValue({})
}

beforeEach(() => {
  state.online = new Set()
})
afterEach(() => {
  cleanup()
  mockApi.get.mockReset()
  mockApi.patch.mockReset()
})

describe('Chat page', () => {
  it('prompts to select a conversation when there are none', async () => {
    respondWith([])
    render(<Chat />)

    expect(await screen.findByText('select a conversation')).toBeDefined()
  })

  it('shows the active conversation header with the participants names', async () => {
    respondWith([{ ...conversation, participants: [bob, carol] }])
    render(<Chat />)

    expect(await screen.findByText(/bob.*carol|carol.*bob/)).toBeDefined()
    expect(screen.getByTestId('thread')).toBeDefined()
    expect(screen.getByTestId('input')).toBeDefined()
  })

  it('shows Online when a participant is online, and not otherwise', async () => {
    respondWith([conversation])
    const { unmount } = render(<Chat />)
    await screen.findByText('bob')
    expect(screen.queryByText('Online')).toBeNull()
    unmount()

    state.online = new Set(['u2'])
    render(<Chat />)
    expect(await screen.findByText('Online')).toBeDefined()
  })

  it("shows a loading spinner until the active conversation's messages arrive", async () => {
    let release!: (v: unknown) => void
    const held = new Promise((r) => {
      release = r
    })
    mockApi.get.mockImplementation((path: string) => {
      if (path.includes('/messages')) return held
      return Promise.resolve({ json: () => Promise.resolve({ conversations: [conversation], nextCursor: null }) })
    })
    mockApi.patch.mockResolvedValue({})
    render(<Chat />)

    expect(await screen.findByTestId('messages-loading')).toBeDefined()
    expect(screen.queryByTestId('thread')).toBeNull()
    // The header is already up: it's clear which conversation is loading.
    expect(screen.getByText('bob')).toBeDefined()

    await act(async () => {
      release({ json: () => Promise.resolve({ messages: [], hasMore: false }) })
    })

    await waitFor(() => expect(screen.getByTestId('thread')).toBeDefined())
    expect(screen.queryByTestId('messages-loading')).toBeNull()
  })

  it('shows an error with a retry when the messages fail to load, then the thread once it works', async () => {
    let fail = true
    mockApi.get.mockImplementation((path: string) => {
      if (path.includes('/messages')) {
        return fail
          ? Promise.reject(new Error('HTTP 500'))
          : Promise.resolve({ json: () => Promise.resolve({ messages: [], hasMore: false }) })
      }
      return Promise.resolve({ json: () => Promise.resolve({ conversations: [conversation], nextCursor: null }) })
    })
    mockApi.patch.mockResolvedValue({})
    render(<Chat />)

    expect(await screen.findByText('Could not load messages')).toBeDefined()
    expect(screen.queryByTestId('messages-loading')).toBeNull()

    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.getByTestId('thread')).toBeDefined())
    expect(screen.queryByText('Could not load messages')).toBeNull()
  })

  it('asks the user to pick people when the new-chat list opens with nobody selected', async () => {
    respondWith([conversation])
    render(<Chat />)
    await screen.findByText('bob')

    fireEvent.click(screen.getByText('toggle list'))

    expect(await screen.findByText('Select one or more people to start a conversation')).toBeDefined()
    expect(screen.queryByTestId('thread')).toBeNull()
  })

  it('shows the selected people as the header while composing a new conversation', async () => {
    respondWith([conversation])
    render(<Chat />)
    await screen.findByText('bob')
    fireEvent.click(screen.getByText('toggle list'))
    await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith('/users'))

    await act(async () => {
      fireEvent.click(screen.getByText('pick first user'))
    })

    expect(await screen.findByText('carol')).toBeDefined()
    expect(screen.getByTestId('input')).toBeDefined()
    expect(screen.queryByText('Online')).toBeNull() // only shown for an existing conversation
  })
})

describe('Chat page drafts', () => {
  it("doesn't carry a draft over to someone else", async () => {
    respondWith([conversation])
    render(<Chat />)
    const input = () => screen.getByTestId('input') as HTMLInputElement
    await screen.findByText('bob')
    fireEvent.change(input(), { target: { value: 'for bob' } })

    fireEvent.click(screen.getByText('toggle list'))
    await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith('/users'))
    await act(async () => fireEvent.click(screen.getByText('pick first user')))
    expect(input().value).toBe('')

    await act(async () => fireEvent.click(screen.getByText('open c1')))
    expect(input().value).toBe('for bob')
  })
})

describe('Chat page on a phone', () => {
  const click = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })))
  const listHidden = () => screen.queryByText('list hidden on phones') !== null

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('stays on the list until a conversation is picked, and Back returns to it', async () => {
    respondWith([conversation])
    render(<Chat />)
    await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith('/conversations'))
    expect(screen.queryByTestId('thread')).toBeNull()
    expect(listHidden()).toBe(false)

    await click('open c1')
    expect(await screen.findByTestId('thread')).toBeDefined()
    expect(listHidden()).toBe(true)

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }))

    await click('Back')
    expect(screen.queryByTestId('thread')).toBeNull()
    expect(listHidden()).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'open c1' }))
  })

  it('keeps the people list up while picking, until Next', async () => {
    respondWith([])
    render(<Chat />)
    await click('toggle list')
    await click('pick first user')
    expect(listHidden()).toBe(false)

    await click('next')
    expect(listHidden()).toBe(true)

    await click('Back')
    expect(listHidden()).toBe(false)
  })
})
