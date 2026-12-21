import { randomBytes } from 'node:crypto'
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

export interface TestUser {
  username: string
  email: string
  password: string
}

// Unique per call, so repeated runs against the same environment never
// collide and never touch an existing account. The id also seeds the password,
// so it comes from a CSPRNG rather than Math.random().
export function newUser(label: string): TestUser {
  const id = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
  return {
    username: `e2e-${label}-${id}`,
    email: `e2e-${label}-${id}@example.com`,
    password: `pw-${randomBytes(12).toString('hex')}-Aa1!`,
  }
}

// The chat page flags whether its WebSocket is open; wait for that before
// doing anything that depends on realtime delivery.
export async function waitForSocket(page: Page) {
  await expect(page.locator('[data-socket-connected="true"]')).toBeVisible()
}

export async function register(page: Page, user: TestUser) {
  await page.goto('/register')
  await page.getByPlaceholder('email').fill(user.email)
  await page.getByPlaceholder('username').fill(user.username)
  await page.getByPlaceholder('password').fill(user.password)
  await page.getByRole('button', { name: 'Submit' }).click()
  await waitForSocket(page)
}

// Starts a brand-new conversation with `other` and sends the first message.
export async function startConversation(page: Page, other: TestUser, firstMessage: string) {
  await page.getByTestId('sidebar-toggle').click()
  await page.getByRole('button', { name: `Start chat with ${other.username}` }).click()
  await send(page, firstMessage)
  await expectSent(page, firstMessage)
}

export async function send(page: Page, text: string) {
  const input = page.getByTestId('message-input')
  await input.fill(text)
  await input.press('Enter')
}

// Creating a conversation is two steps (create it, then send the first message
// over the socket). Anything that reloads or navigates before the message shows
// up in the thread can cancel that, so wait for it.
async function expectSent(page: Page, text: string) {
  await expect(threadMessage(page, text)).toBeVisible()
}

export function threadMessage(page: Page, text: string) {
  return page.getByTestId('message-thread').getByText(text, { exact: true })
}

// The conversation list entry for a conversation that includes `other`.
export function conversationWith(page: Page, other: TestUser) {
  return page.getByRole('button', { name: new RegExp(`^Conversation with .*${other.username}`) })
}

export async function openConversationWith(page: Page, other: TestUser) {
  await page.getByRole('button', { name: new RegExp(`^Conversation with ${other.username}`) }).click()
}

// A fresh page load opens a new socket, and $connect joins it to every
// conversation that exists at that moment.
export async function reloadAndReconnect(page: Page) {
  await page.reload()
  await waitForSocket(page)
}

// ---------------------------------------------------------------------------
// Auth

export async function login(page: Page, user: TestUser) {
  await page.goto('/login')
  await page.getByPlaceholder('email').fill(user.email)
  await page.getByPlaceholder('password').fill(user.password)
  await page.getByRole('button', { name: 'Submit' }).click()
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: 'log out' }).click()
  await expect(page).toHaveURL(/\/login$/)
}

// ---------------------------------------------------------------------------
// Several users at once

export interface Session {
  user: TestUser
  context: BrowserContext
  page: Page
}

// Registers `labels.length` users, each in its own browser context (separate
// cookies, so separate logins), in parallel. Every user exists before this
// returns, so each one's "start a chat" list includes all the others.
export async function createSessions(browser: Browser, ...labels: string[]): Promise<Session[]> {
  return Promise.all(
    labels.map(async (label) => {
      const context = await browser.newContext()
      const page = await context.newPage()
      const user = newUser(label)
      await register(page, user)
      return { user, context, page }
    }),
  )
}

// ---------------------------------------------------------------------------
// Conversations

// Starts one conversation with several users at once and sends the first
// message. Selecting more than one user in the list makes it a group.
export async function startGroupConversation(page: Page, others: TestUser[], firstMessage: string) {
  await page.getByTestId('sidebar-toggle').click()
  for (const other of others) {
    await page.getByRole('button', { name: `Start chat with ${other.username}` }).click()
  }
  await send(page, firstMessage)
  await expectSent(page, firstMessage)
}

// The conversation list entry for a conversation that includes `other`.
export function conversationWith(page: Page, other: TestUser) {
  return page.getByRole('button', { name: new RegExp(`^Conversation with .*${other.username}`) })
}

// For users with exactly one conversation, whoever it's with.
export async function openOnlyConversation(page: Page) {
  await page.getByTestId('conversation-item').first().click()
}

// Joined to a fresh conversation after startConversation: reload everyone
// involved so each socket is registered for it ($connect joins the
// conversations that exist when the socket opens).
export async function reloadAll(...pages: Page[]) {
  for (const page of pages) await reloadAndReconnect(page)
}
