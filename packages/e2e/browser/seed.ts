import WebSocket from 'ws'
import { newUser, type TestUser } from './helpers.js'

// Test setup that talks to the deployed API and WebSocket directly, with no
// browser. Used where a test needs a lot of existing data (say, a hundred
// messages) that would take far too long to type through the UI. It goes
// through the same public /api and WebSocket endpoints the client uses, so
// nothing here is mocked; the browser is then used only for what's under test.

function clientUrl(): string {
  const url = process.env.CLIENT_URL
  if (!url) throw new Error('CLIENT_URL is required')
  return url.replace(/\/$/, '')
}

export interface ApiUser extends TestUser {
  id: string
  cookie: string
}

async function api(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const { cookie, ...rest } = init
  const res = await fetch(`${clientUrl()}/api${path}`, {
    ...rest,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(rest.headers ?? {}),
    },
  })
  if (!res.ok) throw new Error(`${rest.method ?? 'GET'} /api${path} -> ${res.status} ${await res.text()}`)
  return res
}

export async function apiRegister(label: string): Promise<ApiUser> {
  const user = newUser(label)
  const res = await api('/auth/register', { method: 'POST', body: JSON.stringify(user) })
  const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('token='))
  if (!setCookie) throw new Error('register did not return a session cookie')
  const { id } = (await res.json()) as { id: string }
  return { ...user, id, cookie: setCookie.split(';')[0] }
}

export async function apiCreateConversation(from: ApiUser, others: ApiUser[]): Promise<string> {
  const res = await api('/conversations', {
    method: 'POST',
    cookie: from.cookie,
    body: JSON.stringify({ participantIds: others.map((o) => o.id) }),
  })
  return ((await res.json()) as { id: string }).id
}

export interface LiveClient {
  // Sends one message and resolves once the server has stored and echoed it.
  send(conversationId: string, body: string): Promise<void>
  close(): void
}

// Opens a WebSocket the way the client does: exchange the session cookie for
// a one-time ticket, then connect with it. Open it AFTER the conversation
// exists, because $connect only joins conversations that already exist.
export async function openLiveClient(user: ApiUser): Promise<LiveClient> {
  const res = await api('/auth/ws-ticket', { cookie: user.cookie })
  const { token, url } = (await res.json()) as { token: string; url: string }

  const ws = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })

  const waiting = new Map<string, () => void>()
  ws.on('message', (data) => {
    try {
      const parsed = JSON.parse(data.toString()) as { type?: string; message?: { body?: string } }
      const body = parsed.type === 'message:new' ? parsed.message?.body : undefined
      if (body !== undefined) waiting.get(body)?.()
    } catch {
      // not JSON: ignore
    }
  })

  return {
    send(conversationId, body) {
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no echo for "${body}"`)), 15_000)
        waiting.set(body, () => {
          clearTimeout(timer)
          waiting.delete(body)
          resolve()
        })
        ws.send(JSON.stringify({ action: 'sendMessage', conversationId, body }))
      })
    },
    close: () => ws.close(),
  }
}

function range(from: number, toExclusive: number): number[] {
  return Array.from({ length: toExclusive - from }, (_, i) => from + i)
}

export function messageBody(n: number): string {
  return `msg ${String(n).padStart(3, '0')}`
}

// A reader (B) and a sender (A) with `count` existing messages from A in one
// conversation. Returns A's live socket, still open, for sending more.
export async function seedConversation(count: number) {
  const [a, b] = [await apiRegister('a'), await apiRegister('b')]
  const conversationId = await apiCreateConversation(a, [b])
  const live = await openLiveClient(a)
  // Batches of 10 go out concurrently, which is much faster than one by one.
  // Within a batch the stored order can shuffle, so the last message is sent
  // alone, after everything else: `messageBody(count)` is reliably the latest.
  const BATCH = 10
  for (let start = 1; start < count; start += BATCH) {
    const end = Math.min(start + BATCH, count)
    await Promise.all(range(start, end).map((i) => live.send(conversationId, messageBody(i))))
  }
  await live.send(conversationId, messageBody(count))
  return { a, b, conversationId, live }
}
