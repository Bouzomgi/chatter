import WebSocket from 'ws'
import { newUser, type TestUser } from './helpers.js'

// Test setup that bypasses the browser, for tests needing lots of existing data
// (say, a hundred messages) too slow to type through the UI. It uses the same
// public /api and WebSocket endpoints as the client; nothing is mocked.

function clientUrl(): string {
  const url = process.env.CLIENT_URL
  if (!url) throw new Error('CLIENT_URL is required')
  return url.replace(/\/$/, '')
}

interface ApiUser extends TestUser {
  id: string
  cookie: string
}

async function api(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const { cookie, ...rest } = init
  const res = await fetch(`${clientUrl()}/api${path}`, {
    ...rest,
    headers: {
      'content-type': 'application/json',
      ...(process.env.STAGING_ACCESS_KEY
        ? { authorization: `Basic ${Buffer.from(`staging:${process.env.STAGING_ACCESS_KEY}`).toString('base64')}` }
        : {}),
      ...(cookie ? { cookie } : {}),
      ...(rest.headers ?? {}),
    },
  })
  if (!res.ok) throw new Error(`${rest.method ?? 'GET'} /api${path} -> ${res.status} ${await res.text()}`)
  return res
}

async function apiRegister(label: string): Promise<ApiUser> {
  const user = newUser(label)
  const res = await api('/auth/register', { method: 'POST', body: JSON.stringify(user) })
  const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-token='))
  if (!setCookie) throw new Error('register did not return a session cookie')
  const { id } = (await res.json()) as { id: string }
  return { ...user, id, cookie: setCookie.split(';')[0] }
}

async function apiCreateConversation(from: ApiUser, others: ApiUser[]): Promise<string> {
  const res = await api('/conversations', {
    method: 'POST',
    cookie: from.cookie,
    body: JSON.stringify({ participantIds: others.map((o) => o.id) }),
  })
  return ((await res.json()) as { id: string }).id
}

interface LiveClient {
  // Resolves once the server has stored and echoed the message.
  send(conversationId: string, body: string): Promise<void>
  close(): void
}

// Open AFTER the conversation exists: $connect only joins existing conversations.
async function openLiveClient(user: ApiUser): Promise<LiveClient> {
  const res = await api('/auth/ws-ticket', { cookie: user.cookie })
  const { token, url } = (await res.json()) as { token: string; url: string }

  const ws = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })

  const waiting = new Map<string, () => void>()
  // Anything besides echoes, such as an API Gateway error or a close, to explain
  // a message that never comes back (#141).
  const unexpected: string[] = []
  const note = (what: string) => unexpected.push(`${new Date().toISOString()} ${what}`)
  ws.on('close', (code, reason) => note(`closed ${code} ${reason}`))
  ws.on('error', (err) => note(`error ${err.message}`))
  ws.on('message', (data) => {
    const text = data.toString()
    try {
      const parsed = JSON.parse(text) as { type?: string; message?: { body?: string } }
      const body = parsed.type === 'message:new' ? parsed.message?.body : undefined
      if (body !== undefined) waiting.get(body)?.()
      else note(`frame ${text}`)
    } catch {
      note(`frame ${text}`)
    }
  })

  return {
    send(conversationId, body) {
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const seen = unexpected.slice(-10).join('\n') || 'nothing else received'
          reject(new Error(`no echo for "${body}"\n${seen}`))
        }, 15_000)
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

// A reader (B) and a sender (A) with `count` messages from A. Returns A's open socket.
export async function seedConversation(count: number) {
  const [a, b] = [await apiRegister('a'), await apiRegister('b')]
  const conversationId = await apiCreateConversation(a, [b])
  const live = await openLiveClient(a)
  // Batches go out concurrently (faster) but can store out of order within a
  // batch, so the last message is sent alone: messageBody(count) is reliably the latest.
  const BATCH = 10
  for (let start = 1; start < count; start += BATCH) {
    const end = Math.min(start + BATCH, count)
    await Promise.all(range(start, end).map((i) => live.send(conversationId, messageBody(i))))
  }
  await live.send(conversationId, messageBody(count))
  return { a, b, conversationId, live }
}
