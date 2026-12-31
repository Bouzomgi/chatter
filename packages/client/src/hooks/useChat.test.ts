import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useChat } from './useChat.js'
import type { Conversation, Message, UserSummary } from '@chatter/shared'

const { socketHandlers, mockSocket } = vi.hoisted(() => {
  const socketHandlers: Record<string, ((...args: unknown[]) => void)[]> = {}
  const mockSocket = {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      socketHandlers[event] = socketHandlers[event] ?? []
      socketHandlers[event].push(handler)
    }),
    off: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      socketHandlers[event] = (socketHandlers[event] ?? []).filter((h) => h !== handler)
    }),
    sendMessage: vi.fn(),
    isOpen: vi.fn(() => true),
  }
  return { socketHandlers, mockSocket }
})

vi.mock('../lib/socket.js', () => ({ socket: mockSocket }))

const mockSetActiveConversationId = vi.fn()
vi.mock('../context/socket.js', () => ({
  useSocket: () => ({ setActiveConversationId: mockSetActiveConversationId }),
}))

vi.mock('../context/auth.js', () => ({
  useAuth: () => ({
    user: { id: 'user-1', username: 'alice', email: 'a@example.com', avatarIndex: 0, createdAt: '' },
  }),
}))

const { mockApi } = vi.hoisted(() => ({ mockApi: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }))
vi.mock('../lib/api.js', () => ({ api: mockApi }))

const bob: UserSummary = { id: 'user-2', username: 'bob', avatarIndex: 1 }
const carol: UserSummary = { id: 'user-3', username: 'carol', avatarIndex: 2 }

const conv1: Conversation = {
  id: 'conv-1',
  createdAt: '2024-01-01T10:00:00Z',
  participants: [bob],
  latestMessage: { body: 'hello', senderId: 'user-2', createdAt: '2024-01-01T10:00:00Z' },
  unread: false,
}

const conv2: Conversation = {
  id: 'conv-2',
  createdAt: '2024-01-01T09:00:00Z',
  participants: [carol],
  latestMessage: { body: 'hey', senderId: 'user-3', createdAt: '2024-01-01T09:00:00Z' },
  unread: true,
}

function makeMsg(override: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    conversationId: 'conv-1',
    senderId: 'user-2',
    body: 'hi',
    createdAt: '2024-01-01T10:00:00Z',
    cursor: '2024-01-01T10:00:00Z#m1',
    ...override,
  }
}

const noMessages = { messages: [], hasMore: false }
const someMsgs = { messages: [makeMsg()], hasMore: false }

function emitSocket(event: string, payload: unknown) {
  socketHandlers[event]?.forEach((h) => h(payload))
}

beforeEach(() => {
  Object.keys(socketHandlers).forEach((k) => delete socketHandlers[k])
  mockSetActiveConversationId.mockReset()
  mockSocket.sendMessage.mockReset()
  mockApi.patch.mockResolvedValue({})
  mockApi.get.mockImplementation((path: string) => {
    if (path === '/conversations')
      return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
    if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
    if (path === '/conversations/conv-2/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
    if (path === '/users')
      return Promise.resolve({ json: () => Promise.resolve({ users: [bob, carol], nextCursor: null }) })
    return Promise.resolve({ json: () => Promise.resolve(null) })
  })
})

describe('useChat — initial load', () => {
  it('fetches conversations on mount and marks loaded', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    expect(result.current.state.conversations).toHaveLength(1)
    expect(result.current.state.conversations[0].id).toBe('conv-1')
  })

  it('auto-selects the first conversation after load', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    expect(mockSetActiveConversationId).toHaveBeenCalledWith('conv-1')
  })

  it('does not auto-select if there are no conversations', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    expect(result.current.state.activeConversationId).toBeNull()
  })
})

describe('useChat — selectConversation', () => {
  it('fetches messages and activates the conversation', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(someMsgs) })
      if (path === '/conversations/conv-2/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    await act(async () => {
      await result.current.selectConversation('conv-2')
    })

    expect(result.current.state.activeConversationId).toBe('conv-2')
    expect(mockApi.get).toHaveBeenCalledWith('/conversations/conv-2/messages')
  })

  it('does not re-fetch messages if already cached', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(someMsgs) })
      if (path === '/conversations/conv-2/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    const getCallsBefore = mockApi.get.mock.calls.length
    await act(async () => {
      await result.current.selectConversation('conv-1')
    })

    const getCallsAfter = mockApi.get.mock.calls.length
    expect(getCallsAfter).toBe(getCallsBefore)
  })

  it('calls PATCH read and sets activeConversationId on the socket context', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-1/read')
    expect(mockSetActiveConversationId).toHaveBeenCalledWith('conv-1')
  })
})

describe('useChat — loadMore', () => {
  it('prepends older messages', async () => {
    const older = makeMsg({ id: 'm-old', body: 'older message', createdAt: '2024-01-01T09:00:00Z' })
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(someMsgs) })
      if (path === `/conversations/conv-1/messages?before=${makeMsg().cursor}`)
        return Promise.resolve({ json: () => Promise.resolve({ messages: [older], hasMore: false }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.activeMessages).toHaveLength(1))

    await act(async () => {
      await result.current.loadMore('conv-1')
    })

    expect(result.current.activeMessages).toHaveLength(2)
    expect(result.current.activeMessages![0].id).toBe('m-old')
    expect(result.current.activeMessages![1].id).toBe('m1')
  })

  it('updates hasMore flag after load', async () => {
    const older = makeMsg({ id: 'm-old' })
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(someMsgs) })
      if (path === `/conversations/conv-1/messages?before=${makeMsg().cursor}`)
        return Promise.resolve({ json: () => Promise.resolve({ messages: [older], hasMore: true }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.activeMessages).toHaveLength(1))

    await act(async () => {
      await result.current.loadMore('conv-1')
    })
    expect(result.current.activeHasMore).toBe(true)
  })
})

describe('useChat — socket message:new', () => {
  it('appends incoming message to the conversation', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    const incomingMsg = makeMsg({ id: 'm-incoming', senderId: 'user-2' })
    act(() => {
      emitSocket('message:new', incomingMsg)
    })

    expect(result.current.activeMessages).toHaveLength(1)
    expect(result.current.activeMessages![0].id).toBe('m-incoming')
  })

  it('marks conversation unread when message arrives in a non-active conversation', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/conversations/conv-2/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    const msgForConv2 = makeMsg({ id: 'm-2', conversationId: 'conv-2', senderId: 'user-3' })
    act(() => {
      emitSocket('message:new', msgForConv2)
    })

    const c2 = result.current.state.conversations.find((c) => c.id === 'conv-2')
    expect(c2?.unread).toBe(true)
  })

  it('calls PATCH read when message arrives in the active conversation', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    mockApi.patch.mockReset()
    const incomingMsg = makeMsg({ id: 'm-in', senderId: 'user-2' })
    act(() => {
      emitSocket('message:new', incomingMsg)
    })

    expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-1/read')
  })

  it('does not mark conversation unread when the incoming message is from the current user', async () => {
    const conv2Read: Conversation = { ...conv2, unread: false }
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2Read], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/conversations/conv-2/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    // Own message arrives on conv-2 (e.g. sent from another tab)
    const ownMsg = makeMsg({ id: 'm-own', conversationId: 'conv-2', senderId: 'user-1' })
    act(() => {
      emitSocket('message:new', ownMsg)
    })

    const c2 = result.current.state.conversations.find((c) => c.id === 'conv-2')
    expect(c2?.unread).toBe(false)
  })
})

describe('useChat — sendMessage', () => {
  it('sends over the socket; the message appears once the server echoes it back', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    await act(async () => {
      await result.current.sendMessage('hello')
    })

    expect(mockSocket.sendMessage).toHaveBeenCalledWith('conv-1', 'hello')
    // Nothing appended yet — sendMessage is fire-and-forget; the message only
    // shows up once message:new arrives, same as for anyone else's messages.
    expect(result.current.activeMessages).toHaveLength(0)

    const sentMsg = makeMsg({ id: 'm-sent', body: 'hello', senderId: 'user-1' })
    act(() => {
      emitSocket('message:new', sentMsg)
    })

    expect(result.current.activeMessages).toHaveLength(1)
    expect(result.current.activeMessages![0].id).toBe('m-sent')
  })

  it('is a no-op when there is no active conversation and no pending users', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))

    await act(async () => {
      await result.current.sendMessage('hello')
    })

    expect(mockSocket.sendMessage).not.toHaveBeenCalled()
  })

  it('creates a conversation then sends the first message over the socket', async () => {
    const newConv: Conversation = { ...conv2, id: 'conv-new' }
    mockApi.post.mockResolvedValueOnce({ status: 201, json: () => Promise.resolve(newConv) })

    // Simulate user list: handleToggleUserList then togglePendingUser(carol)
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [], nextCursor: null }) })
      if (path === '/users')
        return Promise.resolve({ json: () => Promise.resolve({ users: [carol], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })

    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    await act(async () => {
      await result.current.togglePendingUser(carol)
    })
    await act(async () => {
      await result.current.sendMessage('hi carol')
    })

    expect(mockApi.post).toHaveBeenCalledWith('/conversations', { participantIds: ['user-3'] })
    expect(mockSocket.sendMessage).toHaveBeenCalledWith('conv-new', 'hi carol')
    expect(result.current.state.activeConversationId).toBe('conv-new')
  })
})

describe('useChat — togglePendingUser', () => {
  beforeEach(async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [], nextCursor: null }) })
      if (path === '/users')
        return Promise.resolve({ json: () => Promise.resolve({ users: [bob, carol], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
  })

  it('adds a user to pendingUsers', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.handleToggleUserList()
    })

    await act(async () => {
      await result.current.togglePendingUser(bob)
    })
    expect(result.current.pendingUsers).toHaveLength(1)
    expect(result.current.pendingUsers[0].id).toBe('user-2')
  })

  it('removes a user who is already pending', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.handleToggleUserList()
    })

    await act(async () => {
      await result.current.togglePendingUser(bob)
    })
    await act(async () => {
      await result.current.togglePendingUser(bob)
    })
    expect(result.current.pendingUsers).toHaveLength(0)
  })

  it('previews an existing conversation when pending users match exactly', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/users') return Promise.resolve({ json: () => Promise.resolve({ users: [bob], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    await act(async () => {
      await result.current.handleToggleUserList()
    })

    await act(async () => {
      await result.current.togglePendingUser(bob)
    })

    expect(result.current.state.activeConversationId).toBe('conv-1')
  })

  // With no conversation matching the pending users, activeConversationId is
  // null on purpose: the chat area shows an empty thread.
  it('sets activeConversationId to null when pending users have no existing conversation', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.handleToggleUserList()
    })

    await act(async () => {
      await result.current.togglePendingUser(carol)
    })
    expect(result.current.state.activeConversationId).toBeNull()
  })
})

describe('useChat — handleToggleUserList', () => {
  it('fetches users the first time the list is opened', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))

    await act(async () => {
      await result.current.handleToggleUserList()
    })

    expect(mockApi.get).toHaveBeenCalledWith('/users')
    expect(result.current.state.users).toHaveLength(2)
  })

  it('does not re-fetch users if already loaded', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    await act(async () => {
      await result.current.handleToggleUserList()
    })
    const getCallsAfterFirst = mockApi.get.mock.calls.filter((c) => c[0] === '/users').length

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    const getCallsAfterSecond = mockApi.get.mock.calls.filter((c) => c[0] === '/users').length

    expect(getCallsAfterSecond).toBe(getCallsAfterFirst)
  })

  it('saves and restores the active conversation when toggling the user list', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/users') return Promise.resolve({ json: () => Promise.resolve({ users: [bob], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    expect(result.current.state.activeConversationId).toBeNull()

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    expect(result.current.state.activeConversationId).toBe('conv-1')
  })

  it('restores original conversation when user list closed after a preview without sending', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/conversations/conv-2/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/users')
        return Promise.resolve({ json: () => Promise.resolve({ users: [bob, carol], nextCursor: null }) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    await act(async () => {
      await result.current.togglePendingUser(carol)
    })
    expect(result.current.state.activeConversationId).toBe('conv-2')

    await act(async () => {
      await result.current.handleToggleUserList()
    })
    expect(result.current.state.activeConversationId).toBe('conv-1')
  })
})

describe('useChat — conversations started by someone else while connected', () => {
  const newConv: Conversation = {
    id: 'conv-new',
    createdAt: '2024-01-02T10:00:00Z',
    participants: [carol],
    latestMessage: { body: 'hello alice', senderId: 'user-3', createdAt: '2024-01-02T10:00:00Z' },
    unread: false, // the server may not have flagged it yet; the client does
  }
  const firstMessage = makeMsg({
    id: 'm-new',
    conversationId: 'conv-new',
    senderId: 'user-3',
    body: 'hello alice',
    createdAt: '2024-01-02T10:00:00Z',
    cursor: '2024-01-02T10:00:00Z#m-new',
  })

  // First load returns only conv-1; after that the list includes the new one.
  function serveNewConversationAfterFirstLoad() {
    let listCalls = 0
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations') {
        listCalls += 1
        const conversations = listCalls === 1 ? [conv1] : [conv1, newConv]
        return Promise.resolve({ json: () => Promise.resolve({ conversations, nextCursor: null }) })
      }
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/conversations/conv-new/messages') {
        return Promise.resolve({ json: () => Promise.resolve({ messages: [firstMessage], hasMore: false }) })
      }
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
  }

  it('fetches the conversation list when a message arrives for a conversation it does not know', async () => {
    serveNewConversationAfterFirstLoad()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    expect(result.current.state.conversations.map((c) => c.id)).toEqual(['conv-1'])

    act(() => {
      emitSocket('message:new', firstMessage)
    })

    await waitFor(() => expect(result.current.state.conversations.map((c) => c.id)).toContain('conv-new'))
  })

  it('marks the new conversation unread, since the user is looking at another one', async () => {
    serveNewConversationAfterFirstLoad()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    act(() => {
      emitSocket('message:new', firstMessage)
    })

    await waitFor(() => expect(result.current.state.conversations.find((c) => c.id === 'conv-new')?.unread).toBe(true))
    expect(result.current.state.activeConversationId).toBe('conv-1')
  })

  it("does not mark a new conversation unread when the message is the user's own", async () => {
    serveNewConversationAfterFirstLoad()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    act(() => {
      emitSocket('message:new', { ...firstMessage, senderId: 'user-1' })
    }) // e.g. sent from another tab

    await waitFor(() => expect(result.current.state.conversations.map((c) => c.id)).toContain('conv-new'))
    expect(result.current.state.conversations.find((c) => c.id === 'conv-new')?.unread).toBe(false)
  })

  it('loads the full history when the new conversation is opened, and keeps the live message that arrived first', async () => {
    serveNewConversationAfterFirstLoad()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    act(() => {
      emitSocket('message:new', firstMessage)
    })
    await waitFor(() => expect(result.current.state.conversations.map((c) => c.id)).toContain('conv-new'))

    // Nothing is cached for it yet, so a message that arrives now can't make
    // the thread look loaded with only that message. It's held back instead.
    const second = makeMsg({
      id: 'm-new-2',
      conversationId: 'conv-new',
      senderId: 'user-3',
      body: 'you there?',
      createdAt: '2024-01-02T10:00:05Z',
      cursor: '2024-01-02T10:00:05Z#m-new-2',
    })
    act(() => {
      emitSocket('message:new', second)
    })
    expect(result.current.state.messages['conv-new']).toBeUndefined()

    await act(async () => {
      await result.current.selectConversation('conv-new')
    })

    expect(mockApi.get).toHaveBeenCalledWith('/conversations/conv-new/messages')
    expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['m-new', 'm-new-2'])
  })
})

describe('useChat — live messages in conversations that are not open', () => {
  it('updates the preview but does not create a one-message history', async () => {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    act(() => {
      emitSocket(
        'message:new',
        makeMsg({
          id: 'm-late',
          conversationId: 'conv-2',
          senderId: 'user-3',
          body: 'latest',
          createdAt: '2024-01-03T00:00:00Z',
        })
      )
    })

    expect(result.current.state.messages['conv-2']).toBeUndefined()
    expect(result.current.state.conversations.find((c) => c.id === 'conv-2')?.latestMessage?.body).toBe('latest')
  })
})

describe('useChat — starting a conversation', () => {
  async function startWithCarol(postResult: { status: number; conv: Conversation }) {
    mockApi.post.mockResolvedValueOnce({ status: postResult.status, json: () => Promise.resolve(postResult.conv) })
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [], nextCursor: null }) })
      if (path === '/users')
        return Promise.resolve({ json: () => Promise.resolve({ users: [carol], nextCursor: null }) })
      if (path === `/conversations/${postResult.conv.id}/messages`) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({ messages: [makeMsg({ id: 'old', conversationId: postResult.conv.id })], hasMore: false }),
        })
      }
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
    const hook = renderHook(() => useChat())
    await waitFor(() => expect(hook.result.current.state.loaded).toBe(true))
    await act(async () => {
      await hook.result.current.handleToggleUserList()
    })
    await act(async () => {
      await hook.result.current.togglePendingUser(carol)
    })
    await act(async () => {
      await hook.result.current.sendMessage('hi carol')
    })
    return hook.result
  }

  it('starts a brand-new conversation with an empty, loaded thread, without fetching history', async () => {
    const newConv: Conversation = { ...conv2, id: 'conv-fresh', latestMessage: null }
    const result = await startWithCarol({ status: 201, conv: newConv })

    expect(mockApi.get).not.toHaveBeenCalledWith('/conversations/conv-fresh/messages')
    expect(result.current.activeMessages).toEqual([])
    act(() => {
      emitSocket(
        'message:new',
        makeMsg({ id: 'first', conversationId: 'conv-fresh', senderId: 'user-1', body: 'hi carol' })
      )
    })
    expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['first'])
  })

  it('loads the history of a conversation that already existed but was not loaded here', async () => {
    const existing: Conversation = { ...conv2, id: 'conv-existing' }
    const result = await startWithCarol({ status: 200, conv: existing })

    expect(mockApi.get).toHaveBeenCalledWith('/conversations/conv-existing/messages')
    expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['old'])
  })
})

describe('useChat — selecting a conversation while its history loads', () => {
  // A response the test releases by hand, to hold a fetch in flight.
  function deferred<T>() {
    let resolve!: (v: T) => void
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }
  const body = (messages: Message[]) => ({ json: () => Promise.resolve({ messages, hasMore: false }) })

  function serve(opts: { conv1Messages?: Promise<unknown>; conv2Messages?: Promise<unknown> }) {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-1/messages') return opts.conv1Messages ?? Promise.resolve(body([]))
      if (path === '/conversations/conv-2/messages') return opts.conv2Messages ?? Promise.resolve(body([]))
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
  }

  it('makes the conversation active at once, with no messages yet, so the page can show a spinner', async () => {
    const pending = deferred<unknown>()
    serve({ conv1Messages: pending.promise })
    const { result } = renderHook(() => useChat())

    // The first conversation is auto-selected; its history is still in flight.
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    expect(result.current.activeMessages).toBeNull()
    expect(mockSetActiveConversationId).toHaveBeenCalledWith('conv-1')

    await act(async () => {
      pending.resolve(body([makeMsg({ id: 'h1' })]))
    })

    await waitFor(() => expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['h1']))
  })

  it('does not fetch again for a conversation whose history is already loaded', async () => {
    serve({})
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.activeMessages).toEqual([]))
    mockApi.get.mockClear()

    await act(async () => {
      await result.current.selectConversation('conv-1')
    })

    expect(mockApi.get).not.toHaveBeenCalledWith('/conversations/conv-1/messages')
    expect(result.current.activeMessages).toEqual([])
  })

  it('keeps a live message that arrives while the history loads, and does not duplicate one the history includes', async () => {
    const pending = deferred<unknown>()
    serve({ conv1Messages: pending.promise })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    const early = makeMsg({ id: 'early', createdAt: '2024-01-01T10:00:01Z', cursor: '2024-01-01T10:00:01Z#early' })
    const late = makeMsg({ id: 'late', createdAt: '2024-01-01T10:00:09Z', cursor: '2024-01-01T10:00:09Z#late' })
    // Both arrive live while the request is in flight, and `early` is also in
    // the response (it was saved before the query ran); `late` is not.
    act(() => {
      emitSocket('message:new', early)
    })
    act(() => {
      emitSocket('message:new', late)
    })
    act(() => {
      emitSocket('message:new', late)
    }) // a repeat of the same frame
    expect(result.current.activeMessages).toBeNull()

    await act(async () => {
      pending.resolve(body([makeMsg({ id: 'h0', cursor: '2024-01-01T10:00:00Z#h0' }), early]))
    })

    await waitFor(() => expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['h0', 'early', 'late']))
    expect(result.current.state.buffered['conv-1']).toBeUndefined()
  })

  it('still updates the conversation preview for a live message while its history loads', async () => {
    const pending = deferred<unknown>()
    serve({ conv1Messages: pending.promise })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    act(() => {
      emitSocket('message:new', makeMsg({ id: 'x', body: 'preview me', createdAt: '2024-01-01T11:00:00Z' }))
    })

    expect(result.current.state.conversations.find((c) => c.id === 'conv-1')?.latestMessage?.body).toBe('preview me')
  })

  it('does not switch back to a conversation whose slow response arrives after you left it', async () => {
    const slow = deferred<unknown>()
    serve({ conv1Messages: slow.promise })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))

    // Move on to conv-2 (fast) while conv-1 is still loading.
    await act(async () => {
      await result.current.selectConversation('conv-2')
    })
    expect(result.current.state.activeConversationId).toBe('conv-2')

    await act(async () => {
      slow.resolve(body([makeMsg({ id: 'slow-1' })]))
    })

    expect(result.current.state.activeConversationId).toBe('conv-2')
    expect(mockSetActiveConversationId).toHaveBeenLastCalledWith('conv-2')
    expect(result.current.state.messages['conv-1']?.map((m) => m.id)).toEqual(['slow-1'])
  })

  it('marks the conversation read as soon as it is selected, not after its history arrives', async () => {
    const pending = deferred<unknown>()
    serve({ conv1Messages: pending.promise })
    renderHook(() => useChat())

    await waitFor(() => expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-1/read'))
  })

  describe('when the history fetch fails', () => {
    function failFirstHistory() {
      let calls = 0
      mockApi.get.mockImplementation((path: string) => {
        if (path === '/conversations')
          return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
        if (path === '/conversations/conv-1/messages') {
          calls++
          return calls === 1
            ? Promise.reject(new Error('HTTP 500'))
            : Promise.resolve({ json: () => Promise.resolve(someMsgs) })
        }
        return Promise.resolve({ json: () => Promise.resolve(null) })
      })
    }

    it('flags the failure instead of leaving the conversation loading', async () => {
      failFirstHistory()
      const { result } = renderHook(() => useChat())

      await waitFor(() => expect(result.current.activeHistoryFailed).toBe(true))
      expect(result.current.activeMessages).toBeNull()
    })

    it('retries, clears the flag and shows the history once it loads', async () => {
      failFirstHistory()
      const { result } = renderHook(() => useChat())
      await waitFor(() => expect(result.current.activeHistoryFailed).toBe(true))

      await act(async () => {
        await result.current.retryHistory()
      })

      expect(result.current.activeHistoryFailed).toBe(false)
      expect(result.current.activeMessages?.map((m) => m.id)).toEqual(['m1'])
    })

    it('stays flagged if the retry fails too', async () => {
      mockApi.get.mockImplementation((path: string) => {
        if (path === '/conversations')
          return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1], nextCursor: null }) })
        return Promise.reject(new Error('HTTP 500'))
      })
      const { result } = renderHook(() => useChat())
      await waitFor(() => expect(result.current.activeHistoryFailed).toBe(true))

      await act(async () => {
        await result.current.retryHistory()
      })

      expect(result.current.activeHistoryFailed).toBe(true)
    })
  })
})

describe('useChat — pages', () => {
  const convAt = (id: string, createdAt: string) => ({
    ...conv1,
    id,
    latestMessage: { body: id, senderId: 'user-2', createdAt },
  })
  const page1 = [convAt('c-new', '2026-01-05T00:00:00.000Z'), convAt('c-mid', '2026-01-04T00:00:00.000Z')]
  const page2 = [convAt('c-old', '2026-01-02T00:00:00.000Z')]

  function servePages() {
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations') {
        return Promise.resolve({ json: () => Promise.resolve({ conversations: page1, nextCursor: 'cursor-1' }) })
      }
      if (path === '/conversations?cursor=cursor-1') {
        return Promise.resolve({ json: () => Promise.resolve({ conversations: page2, nextCursor: null }) })
      }
      if (path.includes('/messages')) return Promise.resolve({ json: () => Promise.resolve(noMessages) })
      if (path === '/users') {
        return Promise.resolve({ json: () => Promise.resolve({ users: [bob], nextCursor: 'u-cursor' }) })
      }
      if (path === '/users?cursor=u-cursor') {
        return Promise.resolve({ json: () => Promise.resolve({ users: [carol], nextCursor: null }) })
      }
      return Promise.resolve({ json: () => Promise.resolve(null) })
    })
  }

  it('loads the next page of conversations from the cursor and ends when there are no more', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    expect(result.current.state.conversationsCursor).toBe('cursor-1')

    await act(async () => {
      await result.current.loadMoreConversations()
    })

    expect(result.current.state.conversations.map((c) => c.id)).toEqual(['c-new', 'c-mid', 'c-old'])
    expect(result.current.state.conversationsCursor).toBeNull()
  })

  it('does nothing when there is no next page', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.loadMoreConversations()
    })
    mockApi.get.mockClear()

    await act(async () => {
      await result.current.loadMoreConversations()
    })

    expect(mockApi.get).not.toHaveBeenCalled()
  })

  it('makes one request at a time while a page is loading', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))

    await act(async () => {
      await Promise.all([result.current.loadMoreConversations(), result.current.loadMoreConversations()])
    })

    const pageRequests = mockApi.get.mock.calls.filter((c) => c[0] === '/conversations?cursor=cursor-1')
    expect(pageRequests).toHaveLength(1)
  })

  it('lets the next scroll retry after a page request fails', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    const original = mockApi.get.getMockImplementation()!
    mockApi.get.mockImplementation((path: string) =>
      path === '/conversations?cursor=cursor-1' ? Promise.reject(new Error('offline')) : original(path)
    )

    await act(async () => {
      await result.current.loadMoreConversations()
    })
    expect(result.current.state.conversationsCursor).toBe('cursor-1')

    mockApi.get.mockImplementation(original)
    await act(async () => {
      await result.current.loadMoreConversations()
    })
    expect(result.current.state.conversations.map((c) => c.id)).toContain('c-old')
  })

  it('keeps the older pages already loaded when the first page is fetched again', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.loadMoreConversations()
    })

    act(() => {
      emitSocket('connect', undefined)
    })

    await waitFor(() => expect(mockApi.get.mock.calls.filter((c) => c[0] === '/conversations')).toHaveLength(2))
    expect(result.current.state.conversations.map((c) => c.id)).toEqual(['c-new', 'c-mid', 'c-old'])
    expect(result.current.state.conversationsCursor).toBeNull()
  })

  it('pages through users the same way', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.handleToggleUserList()
    })
    expect(result.current.state.users.map((u) => u.id)).toEqual([bob.id])
    expect(result.current.state.usersCursor).toBe('u-cursor')

    await act(async () => {
      await result.current.loadMoreUsers()
    })

    expect(result.current.state.users.map((u) => u.id)).toEqual([bob.id, carol.id])
    expect(result.current.state.usersCursor).toBeNull()
  })

  it('does not list a user twice if a page repeats one', async () => {
    servePages()
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => {
      await result.current.handleToggleUserList()
    })
    const original = mockApi.get.getMockImplementation()!
    mockApi.get.mockImplementation((path: string) =>
      path === '/users?cursor=u-cursor'
        ? Promise.resolve({ json: () => Promise.resolve({ users: [bob, carol], nextCursor: null }) })
        : original(path)
    )

    await act(async () => {
      await result.current.loadMoreUsers()
    })

    expect(result.current.state.users.map((u) => u.id)).toEqual([bob.id, carol.id])
  })
})

describe('useChat — unsent messages', () => {
  async function composeToCarol() {
    const view = renderHook(() => useChat())
    await waitFor(() => expect(view.result.current.state.loaded).toBe(true))
    await act(async () => view.result.current.handleToggleUserList())
    await act(async () => view.result.current.togglePendingUser(carol))
    mockApi.post.mockClear()
    return view
  }

  it('creates no conversation while the socket is closed', async () => {
    const { result } = await composeToCarol()
    mockSocket.isOpen.mockReturnValueOnce(false)

    await act(async () => expect(await result.current.sendMessage('hi')).toBe(false))

    expect(mockApi.post).not.toHaveBeenCalled()
  })

  it('reports an unsent message when creating the conversation fails', async () => {
    const { result } = await composeToCarol()
    mockApi.post.mockRejectedValueOnce(new Error('HTTP 500'))

    await act(async () => expect(await result.current.sendMessage('hi')).toBe(false))

    expect(mockSocket.sendMessage).not.toHaveBeenCalled()
    expect(result.current.pendingUsers).toEqual([carol])
  })
})

describe('useChat — failures', () => {
  it('reports a list that could not be loaded, and loads it on retry', async () => {
    const serve = mockApi.get.getMockImplementation()!
    mockApi.get.mockImplementation(() => Promise.reject(new Error('HTTP 500')))
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.listFailed).toBe(true))

    mockApi.get.mockImplementation(serve)
    await act(async () => result.current.retryConversations())

    expect(result.current.state.listFailed).toBe(false)
    expect(result.current.state.conversations).toHaveLength(1)
  })

  it('opens the people list even when it cannot be loaded', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    mockApi.get.mockImplementationOnce(() => Promise.reject(new Error('HTTP 500')))

    await act(async () => result.current.handleToggleUserList())
    expect(result.current.state.showUserList).toBe(true)
    expect(result.current.state.usersFailed).toBe(true)

    await act(async () => result.current.retryUsers())
    expect(result.current.state.users).toHaveLength(2)
  })

  it.each([
    ['HTTP 429', "you've started too many new conversations today"],
    ['HTTP 500', "couldn't start the conversation, press enter to retry"],
  ])('says why a conversation could not be started (%s)', async (failure, shown) => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => result.current.handleToggleUserList())
    await act(async () => result.current.togglePendingUser(carol))
    mockApi.post.mockRejectedValueOnce(new Error(failure))

    await act(async () => expect(await result.current.sendMessage('hi')).toBe(false))
    expect(result.current.state.createError).toBe(shown)

    await act(async () => result.current.togglePendingUser(bob))
    expect(result.current.state.createError).toBeNull()
  })

  it('does not repeat messages an older page overlaps', async () => {
    const serve = mockApi.get.getMockImplementation()!
    mockApi.get.mockImplementation((path: string) =>
      path.startsWith('/conversations/conv-1/messages')
        ? Promise.resolve({ json: () => Promise.resolve(someMsgs) })
        : serve(path)
    )
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.activeMessages).toHaveLength(1))

    await act(async () => result.current.loadMore('conv-1'))

    expect(result.current.activeMessages).toHaveLength(1)
  })
})

describe('useChat — reconnect catch-up', () => {
  const msg = (n: number, conversationId = 'conv-1') =>
    makeMsg({ id: `m${n}`, conversationId, cursor: `2024-01-01T10:00:${String(n).padStart(2, '0')}Z#m${n}` })

  let histories: Record<string, { messages: Message[]; hasMore: boolean } | Error>

  beforeEach(() => {
    histories = { 'conv-1': { messages: [msg(1), msg(2)], hasMore: false } }
    mockApi.patch.mockClear()
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      const history = histories[path.split('/')[2]]
      if (history instanceof Error) return Promise.reject(history)
      return Promise.resolve({ json: () => Promise.resolve(history) })
    })
  })

  async function open() {
    const view = renderHook(() => useChat())
    await waitFor(() => expect(view.result.current.activeMessages).toHaveLength(2))
    return view
  }

  const ids = (messages: Message[] | null) => messages?.map((m) => m.id)

  it('shows messages sent while disconnected in the open conversation', async () => {
    const { result } = await open()
    histories['conv-1'] = { messages: [msg(2), msg(3)], hasMore: true }

    await act(async () => emitSocket('connect', undefined))

    expect(ids(result.current.activeMessages)).toEqual(['m1', 'm2', 'm3'])
    expect(result.current.activeHasMore).toBe(false)
  })

  it('drops older messages when more than a page was missed, so there is no hole', async () => {
    const { result } = await open()
    histories['conv-1'] = { messages: [msg(8), msg(9)], hasMore: true }

    await act(async () => emitSocket('connect', undefined))

    expect(ids(result.current.activeMessages)).toEqual(['m8', 'm9'])
    expect(result.current.activeHasMore).toBe(true)
  })

  it('drops other cached histories, so reopening one fetches it again', async () => {
    histories['conv-2'] = { messages: [msg(1, 'conv-2')], hasMore: false }
    const { result } = await open()
    await act(async () => result.current.selectConversation('conv-2'))
    await act(async () => result.current.selectConversation('conv-1'))

    await act(async () => emitSocket('connect', undefined))
    histories['conv-2'] = { messages: [msg(1, 'conv-2'), msg(4, 'conv-2')], hasMore: false }
    await act(async () => result.current.selectConversation('conv-2'))

    expect(ids(result.current.activeMessages)).toEqual(['m1', 'm4'])
  })

  it('offers a retry when the open history cannot be refetched', async () => {
    const { result } = await open()
    histories['conv-1'] = new Error('offline')

    await act(async () => emitSocket('connect', undefined))

    expect(result.current.activeMessages).toBeNull()
    expect(result.current.activeHistoryFailed).toBe(true)
  })

  it('marks the open conversation read if it got messages meanwhile', async () => {
    const { result } = await open()
    mockApi.get.mockImplementation((path: string) =>
      Promise.resolve({
        json: () =>
          Promise.resolve(
            path === '/conversations'
              ? { conversations: [{ ...conv1, unread: true }], nextCursor: null }
              : histories['conv-1']
          ),
      })
    )
    mockApi.patch.mockClear()

    await act(async () => emitSocket('connect', undefined))

    expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-1/read')
    expect(result.current.state.conversations[0].unread).toBe(false)
  })
})

describe('useChat — timing', () => {
  async function loaded() {
    mockApi.patch.mockClear()
    const view = renderHook(() => useChat())
    await waitFor(() => expect(view.result.current.activeMessages).toEqual([]))
    mockApi.patch.mockClear()
    return view
  }

  const at = (second: number) => ({
    id: `m${second}`,
    createdAt: `2024-01-01T10:00:0${second}Z`,
    cursor: `2024-01-01T10:00:0${second}Z#m${second}`,
  })

  it('orders live messages by cursor, and previews the newest', async () => {
    const { result } = await loaded()

    act(() => {
      emitSocket('message:new', makeMsg({ ...at(2), body: 'second' }))
      emitSocket('message:new', makeMsg({ ...at(1), body: 'first' }))
    })

    expect(result.current.activeMessages!.map((m) => m.body)).toEqual(['first', 'second'])
    expect(result.current.state.conversations[0].latestMessage!.body).toBe('second')
  })

  it('leaves a message unread while the people list is up, until coming back', async () => {
    const { result } = await loaded()
    await act(async () => result.current.handleToggleUserList())

    act(() => emitSocket('message:new', makeMsg(at(1))))
    expect(mockApi.patch).not.toHaveBeenCalled()
    expect(result.current.state.conversations[0].unread).toBe(true)

    await act(async () => result.current.handleToggleUserList())
    expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-1/read')
    expect(result.current.state.conversations[0].unread).toBe(false)
  })

  it('asks again on the next message if the list could not be refetched', async () => {
    const { result } = await loaded()
    const serve = mockApi.get.getMockImplementation()!
    mockApi.get.mockImplementation(() => Promise.reject(new Error('HTTP 500')))

    await act(async () => emitSocket('message:new', makeMsg({ conversationId: 'conv-2' })))
    expect(result.current.state.conversations).toHaveLength(1)

    mockApi.get.mockImplementation((path: string) =>
      path === '/conversations'
        ? Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
        : serve(path)
    )
    await act(async () => emitSocket('message:new', makeMsg({ id: 'm2', conversationId: 'conv-2' })))

    await waitFor(() => expect(result.current.state.conversations).toHaveLength(2))
  })

  it('asks for the list again when a pushed conversation is not in it yet', async () => {
    const { result } = await loaded()
    let calls = 0
    mockApi.get.mockImplementation(() => {
      calls += 1
      const conversations = calls > 1 ? [conv1, conv2] : [conv1]
      return Promise.resolve({ json: () => Promise.resolve({ conversations, nextCursor: null }) })
    })

    act(() => emitSocket('message:new', makeMsg({ conversationId: 'conv-2' })))

    await waitFor(() => expect(result.current.state.conversations).toHaveLength(2), { timeout: 3000 })
    expect(calls).toBe(2)
  })
})

describe('useChat — reopening by picking people', () => {
  it('marks an unread conversation read when a message is sent to it', async () => {
    const serve = mockApi.get.getMockImplementation()!
    mockApi.get.mockImplementation((path: string) =>
      path === '/conversations'
        ? Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
        : serve(path)
    )
    mockApi.post.mockResolvedValue({ status: 200, json: () => Promise.resolve(conv2) })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    await act(async () => result.current.handleToggleUserList())
    await act(async () => result.current.togglePendingUser(carol))
    mockApi.patch.mockClear()

    await act(async () => void (await result.current.sendMessage('hi')))

    expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-2/read')
    expect(result.current.state.conversations.find((c) => c.id === 'conv-2')!.unread).toBe(false)
  })
})

describe('useChat — overlapping history fetches', () => {
  it('keeps a live message when an older response arrives after it', async () => {
    const serve = mockApi.get.getMockImplementation()!
    const respond: ((messages: Message[]) => void)[] = []
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path !== '/conversations/conv-2/messages') return serve(path)
      return new Promise((resolve) => {
        respond.push((messages) => resolve({ json: () => Promise.resolve({ messages, hasMore: false }) }))
      })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    act(() => void result.current.selectConversation('conv-2'))
    act(() => void result.current.selectConversation('conv-1'))
    act(() => void result.current.selectConversation('conv-2'))
    expect(respond).toHaveLength(2)

    await act(async () => respond[0]([]))
    act(() => emitSocket('message:new', makeMsg({ id: 'live', conversationId: 'conv-2' })))
    await act(async () => respond[1]([]))

    expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['live'])
  })
})

describe('useChat — buffered messages across a reconnect', () => {
  it('drops them, so the history has no hole before the newest page', async () => {
    const serve = mockApi.get.getMockImplementation()!
    const newest = [makeMsg({ id: 'm100', conversationId: 'conv-2', cursor: '2024-01-02T00:00:00Z#m100' })]
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path === '/conversations/conv-2/messages')
        return Promise.resolve({ json: () => Promise.resolve({ messages: newest, hasMore: true }) })
      return serve(path)
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    act(() => emitSocket('message:new', makeMsg({ id: 'm1', conversationId: 'conv-2' })))

    await act(async () => emitSocket('connect', undefined))
    await act(async () => result.current.selectConversation('conv-2'))

    expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['m100'])
  })
})

describe('useChat — first connection', () => {
  it('fetches what arrived between the first load and the socket joining', async () => {
    const serve = mockApi.get.getMockImplementation()!
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.activeMessages).toEqual([]))
    mockApi.get.mockImplementation((path: string) =>
      path === '/conversations/conv-1/messages'
        ? Promise.resolve({ json: () => Promise.resolve(someMsgs) })
        : serve(path)
    )

    await act(async () => emitSocket('connect', undefined))

    expect(result.current.activeMessages!.map((m) => m.id)).toEqual(['m1'])
  })
})

describe('useChat — hidden thread', () => {
  it('leaves a message unread until the thread is on screen again', async () => {
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.activeMessages).toEqual([]))
    act(() => result.current.setThreadVisible(false))
    mockApi.patch.mockClear()

    act(() => emitSocket('message:new', makeMsg({ id: 'm9', conversationId: 'conv-1', senderId: 'u2' })))

    expect(mockApi.patch).not.toHaveBeenCalled()
    expect(result.current.state.conversations.find((c) => c.id === 'conv-1')!.unread).toBe(true)

    act(() => result.current.setThreadVisible(true))

    expect(mockApi.patch).toHaveBeenCalledWith('/conversations/conv-1/read')
    expect(result.current.state.conversations.find((c) => c.id === 'conv-1')!.unread).toBe(false)
  })
})

describe('useChat — auto-select', () => {
  it('leaves the people list open when a first conversation arrives', async () => {
    const serve = mockApi.get.getMockImplementation()!
    let conversations: (typeof conv1)[] = []
    mockApi.get.mockImplementation((path: string) =>
      path === '/conversations'
        ? Promise.resolve({ json: () => Promise.resolve({ conversations, nextCursor: null }) })
        : serve(path)
    )
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.loaded).toBe(true))
    act(() => void result.current.handleToggleUserList())
    expect(result.current.state.showUserList).toBe(true)

    conversations = [conv1]
    await act(async () => emitSocket('message:new', makeMsg({ id: 'm9', conversationId: 'conv-1' })))

    expect(result.current.state.conversations).toHaveLength(1)
    expect(result.current.state.showUserList).toBe(true)
    expect(result.current.state.activeConversationId).toBeNull()
  })
})

describe('useChat — history asked for before a reconnect', () => {
  it('is asked for again rather than kept', async () => {
    const serve = mockApi.get.getMockImplementation()!
    const respond: ((messages: Message[]) => void)[] = []
    mockApi.get.mockImplementation((path: string) => {
      if (path === '/conversations')
        return Promise.resolve({ json: () => Promise.resolve({ conversations: [conv1, conv2], nextCursor: null }) })
      if (path !== '/conversations/conv-2/messages') return serve(path)
      return new Promise((resolve) => {
        respond.push((messages) => resolve({ json: () => Promise.resolve({ messages, hasMore: false }) }))
      })
    })
    const { result } = renderHook(() => useChat())
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conv-1'))
    act(() => void result.current.selectConversation('conv-2'))
    act(() => void result.current.selectConversation('conv-1'))

    await act(async () => emitSocket('connect', undefined))
    await act(async () => respond[0]([]))

    expect(respond).toHaveLength(2)
    await act(async () => respond[1]([makeMsg({ id: 'missed', conversationId: 'conv-2' })]))
    expect(result.current.state.messages['conv-2'].map((m) => m.id)).toEqual(['missed'])
  })
})
