import { test, expect } from '@playwright/test'
import {
  conversationWith,
  createSessions,
  openConversationWith,
  openOnlyConversation,
  reloadAll,
  reloadAndReconnect,
  send,
  startConversation,
  startGroupConversation,
  threadMessage,
  waitForSocket,
} from './helpers.js'

test('an unread message marks the conversation and the tab title, and reading it clears both', async ({ browser }) => {
  const [a, b, c] = await createSessions(browser, 'a', 'b', 'c')

  // B ends up with two conversations: one with A and one with C.
  await startConversation(a.page, b.user, 'first from a')
  await startConversation(c.page, b.user, 'first from c')
  await reloadAll(a.page, b.page)

  // B is looking at the conversation with C, so A's messages are not "seen".
  await openConversationWith(b.page, c.user)
  await expect(threadMessage(b.page, 'first from c')).toBeVisible()
  await expect(b.page).toHaveTitle('chatter')

  await send(a.page, 'are you there?')

  await expect(b.page).toHaveTitle('chatter!!!')
  const fromA = conversationWith(b.page, a.user)
  await expect(fromA).toHaveAccessibleName(/, unread$/)

  // Reading it clears the title and the unread mark...
  await fromA.click()
  await expect(threadMessage(b.page, 'are you there?')).toBeVisible()
  await expect(b.page).toHaveTitle('chatter')
  await expect(fromA).not.toHaveAccessibleName(/unread/)

  // ...and that was saved on the server, not just in the page.
  await reloadAndReconnect(b.page)
  await expect(conversationWith(b.page, a.user)).not.toHaveAccessibleName(/unread/)
})

test('a user whose connection drops keeps receiving messages after it reconnects', async ({ browser }) => {
  const [a, b] = await createSessions(browser, 'a', 'b')

  // Pass-through proxy for B's WebSocket so the test can close it (setOffline
  // doesn't close an open socket in Chromium). Install before B's socket opens.
  let dropB: () => void = () => {
    throw new Error("B's socket was never opened through the proxy")
  }
  // While `offline`, B's reconnect attempts are refused, leaving a gap to send into.
  let offline = false
  await b.page.routeWebSocket(/execute-api/, (ws) => {
    if (offline) {
      void ws.close()
      return
    }
    ws.connectToServer()
    dropB = () => ws.close()
  })

  await startConversation(a.page, b.user, 'before the drop')
  await reloadAll(a.page, b.page)
  await openConversationWith(b.page, a.user)
  await expect(threadMessage(b.page, 'before the drop')).toBeVisible()

  offline = true
  dropB()
  await expect(b.page.locator('[data-socket-connected="false"]')).toBeVisible()
  await send(a.page, 'sent during the drop')
  await expect(threadMessage(a.page, 'sent during the drop')).toBeVisible()

  offline = false
  await waitForSocket(b.page)
  // The open conversation catches up on what it missed...
  await expect(threadMessage(b.page, 'sent during the drop')).toBeVisible()

  // ...and new messages arrive live again.
  await send(a.page, 'sent after the reconnect')
  await expect(threadMessage(b.page, 'sent after the reconnect')).toBeVisible()
})

test('a group conversation delivers each message to every participant, live', async ({ browser }) => {
  const [a, b, c] = await createSessions(browser, 'a', 'b', 'c')

  await startGroupConversation(a.page, [b.user, c.user], 'hello both')
  await expect(threadMessage(a.page, 'hello both')).toBeVisible()

  // Everyone reconnects so all three sockets are in the conversation.
  await reloadAll(a.page, b.page, c.page)
  await openOnlyConversation(b.page)
  await openOnlyConversation(c.page)
  await expect(threadMessage(b.page, 'hello both')).toBeVisible()
  await expect(threadMessage(c.page, 'hello both')).toBeVisible()

  await send(a.page, 'a to the group')
  await expect(threadMessage(b.page, 'a to the group')).toBeVisible()
  await expect(threadMessage(c.page, 'a to the group')).toBeVisible()

  // And a reply from one member reaches the other two.
  await send(b.page, 'b to the group')
  await expect(threadMessage(a.page, 'b to the group')).toBeVisible()
  await expect(threadMessage(c.page, 'b to the group')).toBeVisible()
})
