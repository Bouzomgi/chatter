import { API_BASE_URL } from './config.js'

// `any`: each caller knows its own event's payload shape, and a union isn't
// worth it for this few events.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (payload: any) => void

const MAX_RECONNECT_DELAY_MS = 15000
// The server echoes every message it takes back to its sender. After this long
// without one, it wasn't taken, or the connection is dead without knowing it.
export const ECHO_TIMEOUT_MS = 10000

interface Unconfirmed {
  conversationId: string
  body: string
  timer: ReturnType<typeof setTimeout>
}

// Adds the auth handshake and reconnect with backoff that the browser's WebSocket lacks.
class ManagedSocket {
  private ws: WebSocket | null = null
  private listeners: Record<string, Listener[]> = {}
  private manualDisconnect = false
  private reconnectAttempt = 0
  // Bumped by connect and disconnect, so an open() still waiting for its ticket knows it was superseded.
  private generation = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private unconfirmed: Unconfirmed[] = []
  // A change of network leaves the old socket looking open.
  private readonly onOnline = () => this.reconnect()

  on(event: string, handler: Listener): void {
    ;(this.listeners[event] ??= []).push(handler)
  }

  off(event: string, handler: Listener): void {
    this.listeners[event] = (this.listeners[event] ?? []).filter((h) => h !== handler)
  }

  private emit(event: string, payload?: unknown): void {
    this.listeners[event]?.forEach((h) => h(payload))
  }

  connect(): void {
    this.manualDisconnect = false
    this.generation += 1
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    window.addEventListener('online', this.onOnline)
    void this.open()
  }

  disconnect(): void {
    this.manualDisconnect = true
    this.generation += 1
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    window.removeEventListener('online', this.onOnline)
    this.unconfirmed.forEach((m) => clearTimeout(m.timer))
    this.unconfirmed = []
    this.ws?.close()
    this.ws = null
  }

  // Drops the current socket, without waiting for it to admit it is dead.
  private reconnect(): void {
    const old = this.ws
    if (!old) return
    this.ws = null
    old.close()
    this.emit('disconnect')
    this.connect()
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  // False if it couldn't be handed to an open socket. True is not delivery: if
  // no echo follows, `message:unsent` is emitted with what was sent.
  sendMessage(conversationId: string, body: string): boolean {
    if (!this.isOpen()) return false
    this.ws!.send(JSON.stringify({ action: 'sendMessage', conversationId, body }))
    const message: Unconfirmed = {
      conversationId,
      body,
      timer: setTimeout(() => {
        this.unconfirmed = this.unconfirmed.filter((m) => m !== message)
        this.emit('message:unsent', { conversationId, body })
        this.reconnect()
      }, ECHO_TIMEOUT_MS),
    }
    this.unconfirmed.push(message)
    return true
  }

  private confirm(echo: { conversationId?: string; body?: string }): void {
    const index = this.unconfirmed.findIndex((m) => m.conversationId === echo.conversationId && m.body === echo.body)
    if (index === -1) return
    clearTimeout(this.unconfirmed[index].timer)
    this.unconfirmed.splice(index, 1)
  }

  // Exchanges the session cookie for a ticket (GET /auth/ws-ticket), sent as a
  // query param since a WS handshake can't carry the cookie or custom headers.
  // The response also gives the URL: the WebSocket API isn't on our origin.
  private async open(): Promise<void> {
    const generation = this.generation
    let token: string
    let url: string
    try {
      const res = await fetch(`${API_BASE_URL}/auth/ws-ticket`, { credentials: 'include' })
      // The session has expired, so retrying can't work. As api.ts does.
      if (res.status === 401) {
        if (generation === this.generation) window.location.href = '/login'
        return
      }
      if (!res.ok) throw new Error(`ws-ticket request failed: ${res.status}`)
      ;({ token, url } = (await res.json()) as { token: string; url: string })
      if (!url) throw new Error('ws-ticket response had no url')
    } catch {
      if (generation === this.generation) this.scheduleReconnect()
      return
    }
    if (generation !== this.generation) return

    const ws = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
    this.ws = ws

    // A closing socket can still fire events after another has replaced it.
    ws.onopen = () => {
      if (ws !== this.ws) return
      this.reconnectAttempt = 0
      this.emit('connect')
    }

    ws.onclose = () => {
      if (ws !== this.ws) return
      this.emit('disconnect')
      if (!this.manualDisconnect) this.scheduleReconnect()
    }

    ws.onerror = () => {
      ws.close()
    }

    ws.onmessage = (event: MessageEvent<string>) => {
      if (ws !== this.ws) return
      let parsed: { type?: string; message?: unknown }
      try {
        parsed = JSON.parse(event.data)
      } catch {
        return
      }
      if (parsed.type === 'message:new' && parsed.message) this.confirm(parsed.message)
      if (parsed.type) this.emit(parsed.type, parsed.message)
    }
  }

  private scheduleReconnect(): void {
    this.reconnectAttempt += 1
    const delay = Math.min(1000 * 2 ** (this.reconnectAttempt - 1), MAX_RECONNECT_DELAY_MS)
    this.reconnectTimer = setTimeout(() => {
      if (!this.manualDisconnect) void this.open()
    }, delay)
  }
}

export const socket = new ManagedSocket()
