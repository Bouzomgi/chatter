import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import ConversationItem from './ConversationItem.js'
import type { Conversation } from '@chatter/shared'

vi.mock('../../lib/avatars.js', () => ({ getAvatarSrc: () => '/avatar.png' }))

// Frozen to Sunday 2026-05-24 at 3:00 PM UTC (TZ=UTC set in vitest.config)
const NOW = new Date('2026-05-24T15:00:00.000Z')

const base: Conversation = {
  id: 'c1',
  createdAt: '2026-05-01T00:00:00.000Z',
  participants: [{ id: 'u2', username: 'bob', avatarIndex: 0 }],
  latestMessage: null,
  unread: false,
}

function makeConv(createdAt: string): Conversation {
  return { ...base, latestMessage: { body: 'hey', senderId: 'u2', createdAt } }
}

describe('ConversationItem timestamp', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('shows no timestamp when there is no latest message', () => {
    const { queryByText } = render(
      <ConversationItem conversation={base} isActive={false} isOnline={false} onClick={() => {}} />
    )
    expect(queryByText(/AM|PM|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|\d+\/\d+/)).toBeNull()
  })

  it('shows time for a same-day message', () => {
    const { getByText } = render(
      <ConversationItem conversation={makeConv('2026-05-24T10:00:00.000Z')} isActive={false} isOnline={false} onClick={() => {}} />
    )
    expect(getByText('10:00 AM')).toBeTruthy()
  })

  it('shows weekday for a message earlier this week', () => {
    const { getByText } = render(
      <ConversationItem conversation={makeConv('2026-05-23T10:00:00.000Z')} isActive={false} isOnline={false} onClick={() => {}} />
    )
    expect(getByText('Saturday')).toBeTruthy()
  })

  it('shows short date for a message 7+ days old', () => {
    const { getByText } = render(
      <ConversationItem conversation={makeConv('2026-05-17T10:00:00.000Z')} isActive={false} isOnline={false} onClick={() => {}} />
    )
    expect(getByText('5/17/26')).toBeTruthy()
  })
})

describe('ConversationItem appearance and interaction', () => {
  afterEach(cleanup)

  const person = (id: string, username: string) => ({ id, username, avatarIndex: 0 })
  const render3 = (participants: Conversation['participants'], overrides: Partial<Conversation> = {}) =>
    render(
      <ConversationItem
        conversation={{ ...base, participants, ...overrides }}
        isActive={false}
        isOnline={false}
        onClick={() => {}}
      />,
    )

  it('shows one avatar for a one-on-one conversation', () => {
    const { getAllByRole } = render3([person('u2', 'bob')])
    expect(getAllByRole('img')).toHaveLength(1)
  })

  it('shows two avatars for a two-person group', () => {
    const { getAllByRole } = render3([person('u2', 'bob'), person('u3', 'carol')])
    expect(getAllByRole('img').map((i) => i.getAttribute('alt')).sort()).toEqual(['bob', 'carol'])
  })

  it('shows three avatars for a larger group', () => {
    const { getAllByRole } = render3([person('u2', 'bob'), person('u3', 'carol'), person('u4', 'dave'), person('u5', 'erin')])
    expect(getAllByRole('img')).toHaveLength(3)
  })

  it('names the conversation after its participants, and says when it is unread', () => {
    const { getByRole, rerender } = render3([person('u2', 'bob')])
    expect(getByRole('button').getAttribute('aria-label')).toBe('Conversation with bob')

    rerender(
      <ConversationItem
        conversation={{ ...base, participants: [person('u2', 'bob')], unread: true }}
        isActive={false}
        isOnline={false}
        onClick={() => {}}
      />,
    )
    expect(getByRole('button').getAttribute('aria-label')).toBe('Conversation with bob, unread')
  })

  it('shows an unread dot only while unread', () => {
    const { container, rerender } = render3([person('u2', 'bob')])
    expect(container.querySelector('.rounded-full.h-2.w-2')).toBeNull()

    rerender(
      <ConversationItem
        conversation={{ ...base, participants: [person('u2', 'bob')], unread: true }}
        isActive={false}
        isOnline={false}
        onClick={() => {}}
      />,
    )
    expect(container.querySelector('.rounded-full.h-2.w-2')).not.toBeNull()
  })

  it('animates the dot away when an unread conversation is opened, then removes it', () => {
    const conv = { ...base, participants: [person('u2', 'bob')], unread: true }
    const { container, rerender } = render(
      <ConversationItem conversation={conv} isActive={false} isOnline={false} onClick={() => {}} />,
    )

    // Opening it marks it read (unread false) and makes it active.
    rerender(
      <ConversationItem
        conversation={{ ...conv, unread: false }}
        isActive={true}
        isOnline={false}
        onClick={() => {}}
      />,
    )
    const dot = container.querySelector('.rounded-full.h-2.w-2') as HTMLElement
    expect(dot.style.animation).toContain('dot-shrink')

    // jsdom 31's style object has no `animation` property, so React falls
    // back to the vendor-prefixed event name; a real browser sends
    // `animationend`. fireEvent.animationEnd matches neither.
    fireEvent(dot, new Event('webkitAnimationEnd', { bubbles: true }))
    expect(container.querySelector('.rounded-full.h-2.w-2')).toBeNull()
  })

  it('can be activated from the keyboard with Enter or Space, and ignores other keys', () => {
    const onClick = vi.fn()
    const { getByRole } = render(
      <ConversationItem conversation={base} isActive={false} isOnline={false} onClick={onClick} />,
    )
    const item = getByRole('button')

    fireEvent.keyDown(item, { key: 'Enter' })
    fireEvent.keyDown(item, { key: ' ' })
    fireEvent.keyDown(item, { key: 'a' })
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('marks the active conversation with an accent bar', () => {
    const { container, rerender } = render3([person('u2', 'bob')])
    expect(container.querySelector('.w-1.bg-\\[\\#00a676\\]')).toBeNull()

    rerender(<ConversationItem conversation={base} isActive={true} isOnline={false} onClick={() => {}} />)
    expect(container.querySelector('.w-1.bg-\\[\\#00a676\\]')).not.toBeNull()
  })
})
