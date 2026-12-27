import { test, expect, devices, type Page } from '@playwright/test'
import { createSessions, newUser, register, startConversation, threadMessage } from './helpers.js'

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

test('a conversation fits a phone screen', async ({ browser }) => {
  const [a, b] = await createSessions(browser, 'a', 'b')

  await startConversation(a.page, b.user, 'hello from a phone')

  await expect(threadMessage(a.page, 'hello from a phone')).toBeInViewport({ ratio: 1 })
  await expect(a.page.getByTestId('message-input')).toBeInViewport({ ratio: 1 })
})
