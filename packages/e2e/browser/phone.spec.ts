import { test, expect, devices, type Page } from '@playwright/test'
import { newUser, register } from './helpers.js'

test.use({ viewport: devices['iPhone SE'].viewport })

async function expectNoSidewaysScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
}

// Chat itself isn't laid out for phones yet, so this covers the pages around it.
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
