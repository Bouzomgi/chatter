import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The managed socket is a module singleton holding connection state, so each
// test loads a fresh copy. WebSocket and fetch are faked: the tests drive
// "the network" by hand (open it, close it, deliver frames) and fake timers
// drive the reconnect backoff.

class FakeWebSocket {
  static OPEN = 1
  readyState = 0
  static instances: FakeWebSocket[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  sent: string[] = []
  closed = false

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
    this.readyState = 3
    this.onclose?.()
  }
  // test controls
  open() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }
  receive(data: string) {
    this.onmessage?.({ data })
  }
}

const latest = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]
const flush = () => vi.advanceTimersByTimeAsync(0)

let fetchMock: ReturnType<typeof vi.fn>

function ticketResponse(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ token: 'a b/c', url: 'wss://ws.example.com/prod', ...overrides }),
  }
}

// Disconnected after each test, so their window listeners don't pile up.
const loaded: { disconnect(): void }[] = []

async function loadSocket() {
  vi.resetModules()
  const { socket } = await import('./socket.js')
  loaded.push(socket)
  return socket
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeWebSocket.instances = []
  fetchMock = vi.fn().mockResolvedValue(ticketResponse())
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('WebSocket', FakeWebSocket)
})

afterEach(() => {
  loaded.splice(0).forEach((socket) => socket.disconnect())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('socket connect', () => {
  it('exchanges the session for a ticket, then opens the socket at the URL it is given', async () => {
    const socket = await loadSocket()

    socket.connect()
    await flush()

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/ws-ticket', { credentials: 'include' })
    expect(FakeWebSocket.instances).toHaveLength(1)
    // The ticket goes in the query string, URL-encoded.
    expect(latest().url).toBe('wss://ws.example.com/prod?token=a%20b%2Fc')
  })

  it('emits connect each time the socket opens', async () => {
    const socket = await loadSocket()
    const onConnect = vi.fn()
    socket.on('connect', onConnect)

    socket.connect()
    await flush()
    latest().open()
    expect(onConnect).toHaveBeenCalledTimes(1)

    latest().close() // connection lost
    await vi.advanceTimersByTimeAsync(1000) // backoff, then a new ticket and socket
    latest().open()
    expect(onConnect).toHaveBeenCalledTimes(2)
  })

  it('goes to login, and stops retrying, when the session has expired', async () => {
    const location = { href: '/' }
    vi.stubGlobal('location', location)
    fetchMock.mockResolvedValue({ ok: false, status: 401 })
    const socket = await loadSocket()

    socket.connect()
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(location.href).toBe('/login')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the ticket request is rejected', () => fetchMock.mockResolvedValue({ ok: false, status: 500 })],
    ['the ticket request fails', () => fetchMock.mockRejectedValue(new Error('offline'))],
    ['the ticket response has no url', () => fetchMock.mockResolvedValue(ticketResponse({ url: undefined }))],
  ])('opens no socket and retries later when %s', async (_name, arrange) => {
    arrange()
    const socket = await loadSocket()

    socket.connect()
    await flush()
    expect(FakeWebSocket.instances).toHaveLength(0)

    // It tries again after the backoff, and succeeds once the ticket works.
    fetchMock.mockResolvedValue(ticketResponse())
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})

describe('socket messages', () => {
  async function connected() {
    const socket = await loadSocket()
    socket.connect()
    await flush()
    latest().open()
    return socket
  }

  it('delivers server frames to the handler for their type', async () => {
    const socket = await connected()
    const onMessage = vi.fn()
    socket.on('message:new', onMessage)

    latest().receive(JSON.stringify({ type: 'message:new', message: { id: 'm1', body: 'hi' } }))

    expect(onMessage).toHaveBeenCalledWith({ id: 'm1', body: 'hi' })
  })

  it('ignores frames that are not JSON or have no type', async () => {
    const socket = await connected()
    const onMessage = vi.fn()
    socket.on('message:new', onMessage)

    latest().receive('not json')
    latest().receive(JSON.stringify({ message: { id: 'm1' } }))
    latest().receive(JSON.stringify({ type: 'something:else', message: {} }))

    expect(onMessage).not.toHaveBeenCalled()
  })

  it('stops delivering to a handler that was removed', async () => {
    const socket = await connected()
    const onMessage = vi.fn()
    socket.on('message:new', onMessage)
    socket.off('message:new', onMessage)

    latest().receive(JSON.stringify({ type: 'message:new', message: {} }))

    expect(onMessage).not.toHaveBeenCalled()
  })

  it('sends a message as a sendMessage action', async () => {
    const socket = await connected()

    expect(socket.sendMessage('convo-1', 'hello')).toBe(true)

    expect(JSON.parse(latest().sent[0])).toEqual({ action: 'sendMessage', conversationId: 'convo-1', body: 'hello' })
  })
})

describe('socket send while not open', () => {
  it('reports that nothing was sent, before opening and after losing the connection', async () => {
    const socket = await loadSocket()
    socket.connect()
    await flush()
    expect(socket.sendMessage('convo-1', 'hello')).toBe(false)

    latest().open()
    latest().close()
    expect(socket.sendMessage('convo-1', 'hello')).toBe(false)
    expect(latest().sent).toEqual([])
  })
})

describe('socket reconnect', () => {
  it('emits disconnect and retries with exponential backoff, resetting once connected', async () => {
    const socket = await loadSocket()
    const onDisconnect = vi.fn()
    socket.on('disconnect', onDisconnect)
    socket.connect()
    await flush()
    latest().open()

    // First loss: retry after 1s.
    latest().close()
    expect(onDisconnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(FakeWebSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWebSocket.instances).toHaveLength(2)

    // It never opens, and drops again: the delay doubles to 2s.
    latest().close()
    await vi.advanceTimersByTimeAsync(1999)
    expect(FakeWebSocket.instances).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWebSocket.instances).toHaveLength(3)

    // Once it opens, the backoff resets to 1s.
    latest().open()
    latest().close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeWebSocket.instances).toHaveLength(4)
  })

  it('caps the backoff at 15 seconds', async () => {
    const socket = await loadSocket()
    socket.connect()
    await flush()

    // 1, 2, 4, 8, 15 (not 16), 15 ...
    for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
      latest().close()
      const before = FakeWebSocket.instances.length
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(FakeWebSocket.instances).toHaveLength(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(FakeWebSocket.instances).toHaveLength(before + 1)
    }
  })

  it('closes a socket that errors, which then reconnects', async () => {
    const socket = await loadSocket()
    socket.connect()
    await flush()

    latest().onerror?.()

    expect(latest().closed).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('does not reconnect after a deliberate disconnect', async () => {
    const socket = await loadSocket()
    socket.connect()
    await flush()
    latest().open()

    socket.disconnect()
    expect(latest().closed).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('cancels a pending reconnect when disconnected', async () => {
    const socket = await loadSocket()
    socket.connect()
    await flush()
    latest().close() // schedules a retry

    socket.disconnect()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})

describe('socket replacement', () => {
  it('opens one socket when disconnected and reconnected while fetching a ticket', async () => {
    const socket = await loadSocket()

    socket.connect()
    socket.disconnect()
    socket.connect()
    await flush()

    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('opens no socket when disconnected while fetching a ticket', async () => {
    const socket = await loadSocket()

    socket.connect()
    socket.disconnect()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  it('ignores late events from a socket that has been replaced', async () => {
    const socket = await loadSocket()
    socket.connect()
    await flush()
    const old = latest()
    socket.disconnect()
    socket.connect()
    await flush()

    const listener = vi.fn()
    socket.on('disconnect', listener)
    socket.on('message:new', listener)
    old.receive(JSON.stringify({ type: 'message:new', message: {} }))
    old.close()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(listener).not.toHaveBeenCalled()
    expect(FakeWebSocket.instances).toHaveLength(2)
  })
})

describe('socket unconfirmed messages', () => {
  async function opened() {
    const socket = await loadSocket()
    const unsent = vi.fn()
    socket.on('message:unsent', unsent)
    socket.connect()
    await flush()
    latest().open()
    return { socket, unsent }
  }

  it('hands a message back, and reconnects, when no echo arrives', async () => {
    const { socket, unsent } = await opened()

    socket.sendMessage('c1', 'hello')
    await vi.advanceTimersByTimeAsync(10_000)

    expect(unsent).toHaveBeenCalledWith({ conversationId: 'c1', body: 'hello' })
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('does neither once the echo arrives', async () => {
    const { socket, unsent } = await opened()

    socket.sendMessage('c1', 'hello')
    latest().onmessage!({
      data: JSON.stringify({ type: 'message:new', message: { conversationId: 'c1', body: 'hello' } }),
    })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(unsent).not.toHaveBeenCalled()
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('reconnects when the network comes back', async () => {
    await opened()

    window.dispatchEvent(new Event('online'))
    await flush()

    expect(FakeWebSocket.instances).toHaveLength(2)
  })
})
