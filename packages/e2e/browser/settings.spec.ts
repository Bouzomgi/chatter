import { test, expect } from '@playwright/test'
import { conversationWith, createSessions, reloadAndReconnect, startConversation } from './helpers.js'

test('a changed avatar is saved, survives a reload, and other users see it', async ({ browser }) => {
  const [a, b] = await createSessions(browser, 'a', 'b')

  await a.page.getByRole('link', { name: 'settings' }).click()
  await expect(a.page).toHaveURL(/\/settings$/)

  const avatar = a.page.getByTestId('current-avatar')
  const before = await avatar.getAttribute('src')

  // Pick an avatar that differs from the current one.
  await avatar.click()
  const options = a.page.locator('[data-testid^="avatar-option-"] img')
  const count = await options.count()
  let chosenSrc: string | null = null
  for (let i = 0; i < count; i++) {
    const src = await options.nth(i).getAttribute('src')
    if (src !== before) {
      chosenSrc = src
      await options.nth(i).click()
      break
    }
  }
  expect(chosenSrc, 'found an avatar different from the current one').not.toBeNull()
  await expect(avatar).toHaveAttribute('src', chosenSrc!)

  await a.page.getByRole('button', { name: 'Submit' }).click()
  await expect(a.page).toHaveURL(/\/$/)

  // Persisted server-side: still the new avatar after a full reload.
  await a.page.goto('/settings')
  await expect(a.page.getByTestId('current-avatar')).toHaveAttribute('src', chosenSrc!)

  // Another user sees it on A's entry in their own conversation list.
  await startConversation(b.page, a.user, 'hi')
  await reloadAndReconnect(b.page)
  // CSS locator: a button's children aren't exposed as roles, so getByRole('img') can't see inside it.
  await expect(conversationWith(b.page, a.user).locator(`img[alt="${a.user.username}"]`)).toHaveAttribute(
    'src',
    chosenSrc!
  )
})
