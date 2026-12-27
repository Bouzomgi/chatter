import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import ChatPage from './Chat.js'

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
    users,
  }: {
    onSelectConversation: (id: string) => void
    onStartMessage: () => void
    onToggleUserList: () => void
    onTogglePendingUser: (u: unknown) => void
    users: unknown[]
  }) => (
    <div>
      <button onClick={onToggleUserList}>toggle list</button>
      <button onClick={() => users[0] && onTogglePendingUser(users[0])}>pick first user</button>
      <button onClick={() => onSelectConversation('c1')}>open c1</button>
      <button onClick={onStartMessage}>next</button>
    </div>
  ),
}))
vi.mock('../components/chat/MessageThread.js', () => ({ default: () => <div data-testid="thread" /> }))
vi.mock('../components/chat/MessageInput.js', () => ({
  default: ({ onSend }: { onSend: (body: string) => void }) => (
    <div data-testid="input">
      <button onClick={() => onSend('hello')}>send</button>
    </div>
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

const Chat = () => (
  <MemoryRouter>
    <ChatPage />
  </MemoryRouter>
)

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

describe('Chat page URLs', () => {
  function Location() {
    const navigate = useNavigate()
    return (
      <>
        <output>{useLocation().pathname}</output>
        <button onClick={() => navigate(-1)}>browser back</button>
      </>
    )
  }

  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <ChatPage />
        <Location />
      </MemoryRouter>
    )
  const path = () => screen.getByRole('status').textContent
  const click = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })))

  const onPhone = () =>
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  afterEach(() => vi.unstubAllGlobals())

  it('opens the first conversation on a wide screen', async () => {
    respondWith([conversation])
    renderAt('/')

    await waitFor(() => expect(path()).toBe('/chat/c1'))
    expect(await screen.findByTestId('thread')).toBeDefined()
  })

  it('stays on the list on a phone, until a conversation is picked; back returns to it', async () => {
    onPhone()
    respondWith([conversation])
    renderAt('/')
    await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith('/conversations'))
    expect(path()).toBe('/')

    await click('open c1')
    expect(path()).toBe('/chat/c1')
    expect(await screen.findByTestId('thread')).toBeDefined()

    await click('Back')
    expect(path()).toBe('/')
    expect(screen.queryByTestId('thread')).toBeNull()
  })

  it("follows the browser's back button", async () => {
    onPhone()
    respondWith([conversation])
    renderAt('/')

    await click('toggle list')
    expect(path()).toBe('/new')
    await click('browser back')

    expect(path()).toBe('/')
    expect(screen.queryByText('Select one or more people to start a conversation')).toBeNull()
  })

  it('opens the conversation named in the URL', async () => {
    onPhone()
    respondWith([conversation])
    renderAt('/chat/c1')

    expect(await screen.findByTestId('thread')).toBeDefined()
    await click('Back') // nothing of ours behind it, so this goes to the list rather than off the site
    expect(path()).toBe('/')
  })

  it('goes to the list from a URL naming a conversation the user does not have', async () => {
    onPhone()
    respondWith([conversation])
    renderAt('/chat/nope')

    await waitFor(() => expect(path()).toBe('/'))
  })

  it('writes a first message on its own screen, then shows the conversation', async () => {
    onPhone()
    respondWith([])
    mockApi.post.mockResolvedValue({ status: 201, json: () => Promise.resolve({ ...conversation, id: 'c9' }) })
    renderAt('/')
    await click('toggle list')
    await click('pick first user')
    await click('next')
    expect(path()).toBe('/new/message')

    await click('send')
    await waitFor(() => expect(path()).toBe('/chat/c9'))

    await click('browser back')
    expect(path()).toBe('/')
  })

  it('returns to the people picker on a reload of the message screen', async () => {
    onPhone()
    respondWith([])
    renderAt('/new/message')

    await waitFor(() => expect(path()).toBe('/new'))
  })
})
