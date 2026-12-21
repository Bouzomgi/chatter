import { test, expect, type Browser } from '@playwright/test'
import {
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

// KNOWN BUG, kept as an expected failure so it stays visible: creating a
// conversation doesn't join either user's already-open socket to it ($connect
// only joins conversations that existed when the socket opened), so replies
// in a conversation created during the session don't arrive without a reload.
// When this is fixed the test starts passing, Playwright reports that as a
// failure, and the `test.fail` line below should be removed.
test('a brand-new conversation delivers replies live without a reload', async ({ browser }) => {
  test.fail(true, 'createConversation does not join live sockets to the new conversation')
  const { a, b, pageA, pageB } = await twoUsers(browser)

  await startConversation(pageA, b, 'opening message')
  await expect(threadMessage(pageA, 'opening message')).toBeVisible()

  // B has not reloaded: this is the live path for a conversation B's socket
  // was never joined to. Today the conversation doesn't even appear for B. The
  // short assertion timeout keeps that a quick assertion failure (which
  // test.fail accepts) rather than running into the 60s test timeout (which
  // Playwright reports as a real failure).
  await expect(
    pageB.getByRole('button', { name: new RegExp(`^Conversation with ${a.username}`) }),
  ).toBeVisible({ timeout: 10_000 })
  await openConversationWith(pageB, a)
  await expect(threadMessage(pageB, 'opening message')).toBeVisible()

  await send(pageB, 'reply from b')
  await expect(threadMessage(pageA, 'reply from b')).toBeVisible()
})
