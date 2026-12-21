import { randomBytes } from 'node:crypto'
import { expect, type Page } from '@playwright/test'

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
}

export async function send(page: Page, text: string) {
  const input = page.getByTestId('message-input')
  await input.fill(text)
  await input.press('Enter')
}

export function threadMessage(page: Page, text: string) {
  return page.getByTestId('message-thread').getByText(text, { exact: true })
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
