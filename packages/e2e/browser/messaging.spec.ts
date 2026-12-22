import { test, expect, type Browser } from '@playwright/test'
import {
  conversationWith,
  newUser,
  openConversationWith,
  register,
  reloadAndReconnect,
  send,
  startConversation,
  threadMessage,
  type TestUser,
} from './helpers.js'

// Two real browsers (separate contexts, so separate cookies) talking through
// the deployed client, API and WebSocket.
async function twoUsers(browser: Browser) {
  const [ctxA, ctxB] = await Promise.all([browser.newContext(), browser.newContext()])
  const [pageA, pageB] = await Promise.all([ctxA.newPage(), ctxB.newPage()])
  const a: TestUser = newUser('a')
  const b: TestUser = newUser('b')
  // B registers first so B is already in A's user list when A opens chat.
  await register(pageB, b)
  await register(pageA, a)
  return { a, b, pageA, pageB }
}

test('a message persists and the recipient can read it after signing in', async ({ browser }) => {
  const { a, b, pageA, pageB } = await twoUsers(browser)

  await startConversation(pageA, b, 'hello from a')
  await expect(threadMessage(pageA, 'hello from a')).toBeVisible()

  await reloadAndReconnect(pageB)
  await openConversationWith(pageB, a)
  await expect(threadMessage(pageB, 'hello from a')).toBeVisible()
})

test('messages in an existing conversation arrive live, in both directions', async ({ browser }) => {
  const { a, b, pageA, pageB } = await twoUsers(browser)

  await startConversation(pageA, b, 'first message')
  await expect(threadMessage(pageA, 'first message')).toBeVisible()

  // Reload both so each socket reconnects knowing about the conversation.
  await reloadAndReconnect(pageA)
  await reloadAndReconnect(pageB)
  await openConversationWith(pageB, a)
  await expect(threadMessage(pageB, 'first message')).toBeVisible()

  await send(pageA, 'a to b, live')
  await expect(threadMessage(pageB, 'a to b, live')).toBeVisible()

  await send(pageB, 'b to a, live')
  await expect(threadMessage(pageA, 'b to a, live')).toBeVisible()
})

// Neither user reloads after the conversation is created. Creating it joins
// both users' already-open sockets to it, so B's list picks it up live (the
// client fetches the list on a message for a conversation it doesn't know) and
// replies flow back without a reload.
test('a brand-new conversation delivers replies live without a reload', async ({ browser }) => {
  const { a, b, pageA, pageB } = await twoUsers(browser)

  await startConversation(pageA, b, 'opening message')
  await expect(threadMessage(pageA, 'opening message')).toBeVisible()

  // B never reloaded: the conversation and its first message arrive live.
  await expect(conversationWith(pageB, a)).toBeVisible()
  await openConversationWith(pageB, a)
  await expect(threadMessage(pageB, 'opening message')).toBeVisible()

  await send(pageB, 'reply from b')
  await expect(threadMessage(pageA, 'reply from b')).toBeVisible()
})
