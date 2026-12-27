import { test, expect, devices, type Page } from '@playwright/test'
import {
  conversationWith,
  createSessions,
  newUser,
  register,
  reloadAndReconnect,
  startConversation,
  threadMessage,
} from './helpers.js'

test.use({ viewport: devices['iPhone SE'].viewport })

async function expectNoSidewaysScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
}

test('the header and forms fit a phone screen', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByPlaceholder('username')).toBeInViewport({ ratio: 1 })
  await expectNoSidewaysScroll(page)

  await register(page, newUser('phone'))

  await page.getByRole('link', { name: 'settings' }).click()
  await expect(page.getByRole('button', { name: 'log out' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: 'Submit' })).toBeInViewport({ ratio: 1 })
  await expectNoSidewaysScroll(page)

  await page.getByTestId('current-avatar').click()
  await expect(page.getByTestId('avatar-selection-modal')).toBeInViewport({ ratio: 1 })
})

test('a phone shows the list or a conversation, and back returns to the list', async ({ browser }) => {
  const [a, b] = await createSessions(browser, 'a', 'b')
  const input = a.page.getByTestId('message-input')
  const list = a.page.getByTestId('sidebar')

  await startConversation(a.page, b.user, 'hello from a phone')
  await expect(a.page).toHaveURL(/\/chat\/[\w-]+$/)
  await expect(threadMessage(a.page, 'hello from a phone')).toBeInViewport({ ratio: 1 })
  await expect(input).toBeInViewport({ ratio: 1 })
  await expect(list).toBeHidden()

  await a.page.getByRole('button', { name: 'Back' }).click()
  await expect(input).toBeHidden()
  await conversationWith(a.page, b.user).click()

  // A reload stays in the conversation, and the browser's back button leaves it.
  await reloadAndReconnect(a.page)
  await expect(threadMessage(a.page, 'hello from a phone')).toBeVisible()
  await a.page.goBack()
  await expect(a.page).toHaveURL(/\/$/)
  await expect(list).toBeVisible()
  await expect(input).toBeHidden()
})
