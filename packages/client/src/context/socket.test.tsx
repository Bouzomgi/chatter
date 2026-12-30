import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { SocketProvider, useSocket } from './socket.js'

const { socketHandlers, mockSocket, auth } = vi.hoisted(() => {
  const auth = { user: { id: 'user-1', username: 'alice', email: 'a', avatarIndex: 0 } }
  const socketHandlers: Record<string, ((...args: unknown[]) => void)[]> = {}
  const mockSocket = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      socketHandlers[event] = socketHandlers[event] ?? []
      socketHandlers[event].push(handler)
    }),
    off: vi.fn((event: string) => {
      delete socketHandlers[event]
    }),
  }
  return { socketHandlers, mockSocket, auth }
})

vi.mock('../lib/socket.js', () => ({ socket: mockSocket }))

vi.mock('./auth.js', () => ({
  useAuth: () => auth,
}))

function emit(event: string, payload: unknown) {
  socketHandlers[event]?.forEach((h) => h(payload))
}

let testSetActive: (id: string | null) => void = () => {}
function Consumer() {
  const { setActiveConversationId } = useSocket()
  testSetActive = setActiveConversationId
  return null
}

function renderProvider() {
  return render(
    <SocketProvider>
      <Consumer />
    </SocketProvider>
  )
}

const MSG_OTHER = { id: 'm1', conversationId: 'conv-other', senderId: 'user-2', body: 'hi', createdAt: '' }
const MSG_ACTIVE = { id: 'm2', conversationId: 'conv-1', senderId: 'user-2', body: 'yo', createdAt: '' }

describe('SocketContext tab title', () => {
  beforeEach(() => {
    document.title = 'chatter'
    Object.keys(socketHandlers).forEach((k) => delete socketHandlers[k])
  })

  afterEach(() => {
    cleanup()
    document.title = 'chatter'
  })

  it('sets title to chatter!!! when message arrives in a non-active conversation', async () => {
    renderProvider()
    await act(async () => {
      emit('message:new', MSG_OTHER)
    })
    expect(document.title).toBe('chatter!!!')
  })

  it('does not change title when message arrives in the active conversation', async () => {
    renderProvider()
    await act(async () => {
      testSetActive('conv-1')
    })
    await act(async () => {
      emit('message:new', MSG_ACTIVE)
    })
    expect(document.title).toBe('chatter')
  })

  it('resets title to chatter when setActiveConversationId is called', async () => {
    renderProvider()
    await act(async () => {
      emit('message:new', MSG_OTHER)
    })
    expect(document.title).toBe('chatter!!!')
    await act(async () => {
      testSetActive('conv-1')
    })
    expect(document.title).toBe('chatter')
  })

  it('leaves the title alone until a message arrives', async () => {
    renderProvider()
    await act(async () => {})
    expect(document.title).toBe('chatter')
  })

  it('sets the title for a message when no conversation is open', async () => {
    // e.g. the user is on a page other than the chat, so nothing is active.
    renderProvider()
    await act(async () => {
      emit('message:new', MSG_ACTIVE)
    })
    expect(document.title).toBe('chatter!!!')
  })
})

describe('SocketContext connection', () => {
  afterEach(cleanup)

  it('keeps the same socket when the user is updated', () => {
    mockSocket.connect.mockClear()
    const view = renderProvider()

    auth.user = { ...auth.user, avatarIndex: 3 }
    view.rerender(
      <SocketProvider>
        <Consumer />
      </SocketProvider>
    )

    expect(mockSocket.connect).toHaveBeenCalledTimes(1)
  })

  it('keeps the alert when the open conversation is hidden', async () => {
    renderProvider()
    await act(async () => {
      emit('message:new', MSG_OTHER)
      testSetActive(null)
    })
    expect(document.title).toBe('chatter!!!')
  })
})
