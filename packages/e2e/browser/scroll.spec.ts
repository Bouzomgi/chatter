import { test, expect, type Page } from '@playwright/test'
import { login, openOnlyConversation, threadMessage, waitForSocket } from './helpers.js'
import { messageBody, seedConversation } from './seed.js'

// Scroll behavior only matters once the thread overflows the screen, and only
// a real browser lays the page out, so this is checked end to end. The
// conversation is seeded through the API (see seed.ts) because typing that
// many messages through the UI would be slow. Each test asserts that the
// thread really overflows, so OVERFLOW only has to be comfortably more than
// fits on screen.
const OVERFLOW = 25

const thread = (page: Page) => page.getByTestId('message-thread')

function scrollState(page: Page) {
  return thread(page).evaluate((el) => ({
    top: el.scrollTop,
    max: el.scrollHeight - el.clientHeight,
    overflows: el.scrollHeight > el.clientHeight,
  }))
}

// Smooth scrolling is animated, so poll instead of reading once.
async function expectAtBottom(page: Page) {
  await expect
    .poll(async () => {
      const { top, max } = await scrollState(page)
      return max - top
    })
    .toBeLessThan(3)
}

async function openAsReader(page: Page, b: Parameters<typeof login>[1]) {
  await login(page, b)
  await waitForSocket(page)
  await openOnlyConversation(page)
}

test('opening a conversation that overflows starts at the most recent message', async ({ page }) => {
  const { b, live } = await seedConversation(OVERFLOW)
  try {
    await openAsReader(page, b)

    // The latest message is shown and the oldest has scrolled off the top.
    await expect(threadMessage(page, messageBody(OVERFLOW))).toBeInViewport()
    await expect(threadMessage(page, messageBody(1))).toBeAttached()
    await expect(threadMessage(page, messageBody(1))).not.toBeInViewport()
    expect((await scrollState(page)).overflows, 'the thread actually overflows').toBe(true)
    await expectAtBottom(page)
  } finally {
    live.close()
  }
})

test('a new message while reading the latest keeps the thread at the bottom', async ({ page }) => {
  const { b, conversationId, live } = await seedConversation(OVERFLOW)
  try {
    await openAsReader(page, b)
    await expectAtBottom(page)

    await live.send(conversationId, 'arrives live at the bottom')

    await expect(threadMessage(page, 'arrives live at the bottom')).toBeInViewport()
    await expectAtBottom(page)
  } finally {
    live.close()
  }
})

test('a new message while scrolled up does not pull the reader back down', async ({ page }) => {
  const { b, conversationId, live } = await seedConversation(OVERFLOW)
  try {
    await openAsReader(page, b)
    await expectAtBottom(page)

    // Scroll to the middle: far from the bottom (the app only follows new
    // messages within 80px of it) and away from the top (which loads older).
    await thread(page).evaluate((el) => {
      el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2)
    })
    const before = (await scrollState(page)).top
    expect(before).toBeGreaterThan(150)

    await live.send(conversationId, 'arrives while scrolled up')

    await expect(threadMessage(page, 'arrives while scrolled up')).toBeAttached()
    await expect(threadMessage(page, 'arrives while scrolled up')).not.toBeInViewport()
    expect(Math.abs((await scrollState(page)).top - before)).toBeLessThan(3)
  } finally {
    live.close()
  }
})
