import { test, expect } from '@playwright/test'
import { login, logout, newUser, register, waitForSocket } from './helpers.js'

// Auth is where the deployed system has failed in a way no unit test could
// see: the session cookie was rejected by browsers because the API was on a
// different site. These run the real login/session flow end to end.

test('a registered user stays logged in across a reload', async ({ page }) => {
  const user = newUser('session')
  await register(page, user)
  await expect(page).toHaveURL(/\/$/)

  await page.reload()

  // Still logged in: no bounce to /login, header shows the logged-in links,
  // and /auth/me restored the user so the socket reconnects.
  await waitForSocket(page)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: 'log out' })).toBeVisible()
})

test('log out ends the session, and the same user can log back in', async ({ page }) => {
  const user = newUser('relogin')
  await register(page, user)

  await logout(page)

  // The cookie is really gone: a protected page now sends us to login.
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)

  await login(page, user)
  await waitForSocket(page)
  await expect(page).toHaveURL(/\/$/)
})

test('a wrong password is rejected with an error and no session', async ({ page }) => {
  const user = newUser('badpw')
  await register(page, user)
  await logout(page)

  await login(page, { ...user, password: `${user.password}-wrong` })

  await expect(page.getByText('Invalid credentials')).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
})

test('registering a username or email that is taken shows an error', async ({ browser }) => {
  const user = newUser('dup')
  const first = await (await browser.newContext()).newPage()
  await register(first, user)

  // A separate context, so it has no session and can reach /register.
  const second = await (await browser.newContext()).newPage()
  await second.goto('/register')
  await second.getByPlaceholder('email').fill(user.email)
  await second.getByPlaceholder('username').fill(user.username)
  await second.getByPlaceholder('password').fill(user.password)
  await second.getByRole('button', { name: 'Submit' }).click()

  await expect(second.getByText('username or email taken')).toBeVisible()
  await expect(second).toHaveURL(/\/register$/)
})

test('a username differing only in case is taken', async ({ browser }) => {
  const user = newUser('Case')
  const first = await (await browser.newContext()).newPage()
  await register(first, user)

  const second = await (await browser.newContext()).newPage()
  await second.goto('/register')
  await second.getByPlaceholder('email').fill(`other-${user.email}`)
  await second.getByPlaceholder('username').fill(user.username.toLowerCase())
  await second.getByPlaceholder('password').fill(user.password)
  await second.getByRole('button', { name: 'Submit' }).click()

  await expect(second.getByText('username or email taken')).toBeVisible()
})

test('the email matches whatever its casing or spacing', async ({ page }) => {
  const user = newUser('case')
  await register(page, { ...user, email: user.email.toUpperCase() })
  await logout(page)

  await login(page, { ...user, email: `  ${user.email}  ` })

  await expect(page).toHaveURL(/\/$/)
})

test('login accepts the username, whatever its casing', async ({ page }) => {
  const user = newUser('byname')
  await register(page, user)
  await logout(page)

  await login(page, { ...user, email: user.username.toUpperCase() })

  await expect(page).toHaveURL(/\/$/)
})

test('a too-short password is rejected with the reason', async ({ page }) => {
  const user = newUser('weak')
  await page.goto('/register')
  await page.getByPlaceholder('email').fill(user.email)
  await page.getByPlaceholder('username').fill(user.username)
  await page.getByPlaceholder('password').fill('short')
  await page.getByRole('button', { name: 'Submit' }).click()

  await expect(page.getByText('password must be at least 8 characters')).toBeVisible()
  await expect(page).toHaveURL(/\/register$/)
})

test.describe('route protection', () => {
  test('logged out, protected pages redirect to login', async ({ page }) => {
    for (const path of ['/', '/settings']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login$/)
    }
  })

  test('logged in, the login and register pages redirect to the chat', async ({ page }) => {
    await register(page, newUser('guest'))

    for (const path of ['/login', '/register']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/$/)
    }
  })

  test('an unknown route is served by the app, not an error page from the CDN', async ({ page }) => {
    // CloudFront rewrites extension-less paths to index.html (the SPA
    // fallback) and the router then treats them as a protected route.
    await page.goto('/some/page/that/does-not-exist')
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('heading', { name: 'login' })).toBeVisible()
  })
})
