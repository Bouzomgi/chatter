import { randomBytes } from 'node:crypto'
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

export interface TestUser {
  username: string
  email: string
  password: string
}

// Unique per call, so runs never collide or touch an existing account. The id
// seeds the password, hence a CSPRNG rather than Math.random().
export function newUser(label: string): TestUser {
  const id = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
  return {
    username: `e2e-${label}-${id}`,
    email: `e2e-${label}-${id}@example.com`,
    password: `pw-${randomBytes(12).toString('hex')}-Aa1!`,
  }
}

// Wait for this before anything that depends on realtime delivery.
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

// The new-chat list loads a page at a time as you scroll, and staging holds more
// accounts than one page, so scroll until the person is loaded.
async function findUserInList(page: Page, other: TestUser) {
  const person = page.getByRole('button', { name: `Start chat with ${other.username}` })
  await page
    .getByRole('button', { name: /^Start chat with / })
    .first()
    .waitFor()
  for (let i = 0; i < 50 && !(await person.isVisible()); i++) {
    const more = page.getByTestId('load-more')
    if ((await more.count()) === 0) break
    await more.scrollIntoViewIfNeeded()
    await person.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {})
  }
  return person
}

export async function startConversation(page: Page, other: TestUser, firstMessage: string) {
  await page.getByTestId('sidebar-toggle').click()
  await (await findUserInList(page, other)).click()
  // Phones have a step between picking people and writing to them.
  const next = page.getByRole('button', { name: 'next', exact: true })
  if (await next.isVisible()) await next.click()
  await send(page, firstMessage)
  await expectSent(page, firstMessage)
}

export async function send(page: Page, text: string) {
  const input = page.getByTestId('message-input')
  await input.fill(text)
  await input.press('Enter')
}

// Creating a conversation is two steps (create, then send over the socket), and
// a reload or navigation before the message shows up can cancel the second.
async function expectSent(page: Page, text: string) {
  await expect(threadMessage(page, text)).toBeVisible()
}

export function threadMessage(page: Page, text: string) {
  return page.getByTestId('message-thread').getByText(text, { exact: true })
}

export async function openConversationWith(page: Page, other: TestUser) {
  await page.getByRole('button', { name: new RegExp(`^Conversation with ${other.username}`) }).click()
}

// A new socket is joined only to conversations that exist at that moment ($connect).
export async function reloadAndReconnect(page: Page) {
  await page.reload()
  await waitForSocket(page)
}

export async function login(page: Page, user: TestUser) {
  await page.goto('/login')
  await page.getByPlaceholder('username').fill(user.username)
  await page.getByPlaceholder('password').fill(user.password)
  await page.getByRole('button', { name: 'Submit' }).click()
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: 'log out' }).click()
  await expect(page).toHaveURL(/\/login$/)
}

export interface Session {
  user: TestUser
  context: BrowserContext
  page: Page
}

// One user per label, each in its own context (separate cookies). All exist
// before this returns, so each one's "start a chat" list includes the others.
export async function createSessions(browser: Browser, ...labels: string[]): Promise<Session[]> {
  return Promise.all(
    labels.map(async (label) => {
      const context = await browser.newContext()
      const page = await context.newPage()
      const user = newUser(label)
      await register(page, user)
      return { user, context, page }
    })
  )
}

export async function startGroupConversation(page: Page, others: TestUser[], firstMessage: string) {
  await page.getByTestId('sidebar-toggle').click()
  for (const other of others) {
    await (await findUserInList(page, other)).click()
  }
  await send(page, firstMessage)
  await expectSent(page, firstMessage)
}

export function conversationWith(page: Page, other: TestUser) {
  return page.getByRole('button', { name: new RegExp(`^Conversation with .*${other.username}`) })
}

export async function openOnlyConversation(page: Page) {
  await page.getByTestId('conversation-item').first().click()
}

// Reload everyone after startConversation so each socket is joined to the new conversation.
export async function reloadAll(...pages: Page[]) {
  for (const page of pages) await reloadAndReconnect(page)
}
