import { API_BASE_URL } from './config.js'

// `any`: each caller knows its own event's payload shape, and a union isn't
// worth it for this few events.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (payload: any) => void

const MAX_RECONNECT_DELAY_MS = 15000

// Adds the auth handshake and reconnect with backoff that the browser's WebSocket lacks.
class ManagedSocket {
  private ws: WebSocket | null = null
  private listeners: Record<string, Listener[]> = {}
  private manualDisconnect = false
  private hasConnectedOnce = false
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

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
    void this.open()
  }

  disconnect(): void {
    this.manualDisconnect = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.ws?.close()
    this.ws = null
  }

  sendMessage(conversationId: string, body: string): void {
    this.ws?.send(JSON.stringify({ action: 'sendMessage', conversationId, body }))
  }

  // Exchanges the session cookie for a ticket (GET /auth/ws-ticket), sent as a
  // query param since a WS handshake can't carry the cookie or custom headers.
  // The response also gives the URL: the WebSocket API isn't on our origin.
  private async open(): Promise<void> {
    let token: string
    let url: string
    try {
      const res = await fetch(`${API_BASE_URL}/auth/ws-ticket`, { credentials: 'include' })
      if (!res.ok) throw new Error(`ws-ticket request failed: ${res.status}`)
      ;({ token, url } = (await res.json()) as { token: string; url: string })
      if (!url) throw new Error('ws-ticket response had no url')
    } catch {
      this.scheduleReconnect()
      return
    }

    const ws = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
    this.ws = ws

    ws.onopen = () => {
      this.reconnectAttempt = 0
      this.emit('connect')
      if (this.hasConnectedOnce) this.emit('reconnect')
      this.hasConnectedOnce = true
    }

    ws.onclose = () => {
      this.emit('disconnect')
      if (!this.manualDisconnect) this.scheduleReconnect()
    }

    ws.onerror = () => {
      ws.close()
    }

    ws.onmessage = (event: MessageEvent<string>) => {
      let parsed: { type?: string; message?: unknown }
      try {
        parsed = JSON.parse(event.data)
      } catch {
        return
      }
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
