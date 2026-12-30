import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import MessageThread from './MessageThread.js'
import type { Message, UserSummary } from '@chatter/shared'

vi.mock('../../lib/avatars.js', () => ({ getAvatarSrc: () => '/avatar.png' }))

// jsdom doesn't implement scrollIntoView
window.HTMLElement.prototype.scrollIntoView = vi.fn()

// Frozen to Sunday 2026-05-24 at 3:00 PM UTC (TZ=UTC set in vitest.config)
const NOW = new Date('2026-05-24T15:00:00.000Z')

function msg(id: string, senderId: string, createdAt: string, body?: string): Message {
  return { id, conversationId: 'c1', senderId, body: body ?? `body-${id}`, createdAt, cursor: `${createdAt}#${id}` }
}

const alice: UserSummary = { id: 'u1', username: 'alice', avatarIndex: 0 }
const bob: UserSummary = { id: 'u2', username: 'bob', avatarIndex: 1 }
const carol: UserSummary = { id: 'u3', username: 'carol', avatarIndex: 2 }

describe('MessageThread timestamp labels', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('shows a timestamp for the first message', () => {
    const { getByText } = render(
      <MessageThread messages={[msg('1', 'u1', '2026-05-24T10:00:00.000Z')]} currentUserId="u1" />
    )
    expect(getByText('10:00 AM')).toBeTruthy()
  })

  it('does not show a second timestamp when messages are within 2 hours', () => {
    const messages = [msg('1', 'u1', '2026-05-24T10:00:00.000Z'), msg('2', 'u1', '2026-05-24T10:30:00.000Z')]
    const { queryByText } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(queryByText('10:30 AM')).toBeNull()
  })

  it('shows a new timestamp when messages are 2+ hours apart', () => {
    const messages = [msg('1', 'u1', '2026-05-24T10:00:00.000Z'), msg('2', 'u1', '2026-05-24T13:00:00.000Z')]
    const { getByText } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(getByText('10:00 AM')).toBeTruthy()
    expect(getByText('1:00 PM')).toBeTruthy()
  })

  it('shows a new timestamp when messages are on different calendar days', () => {
    const messages = [msg('1', 'u1', '2026-05-23T22:00:00.000Z'), msg('2', 'u1', '2026-05-24T01:00:00.000Z')]
    const { getByText } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(getByText('Saturday 10:00 PM')).toBeTruthy()
    expect(getByText('1:00 AM')).toBeTruthy()
  })
})

describe('MessageThread message spacing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('does not add spacing for a single message', () => {
    const { container } = render(
      <MessageThread messages={[msg('1', 'u1', '2026-05-24T10:00:00.000Z')]} currentUserId="u1" />
    )
    expect(container.querySelector('.flex.mt-2')).toBeNull()
  })

  it('adds spacing when the sender changes', () => {
    const messages = [msg('1', 'u1', '2026-05-24T10:00:00.000Z'), msg('2', 'u2', '2026-05-24T10:00:05.000Z')]
    const { container } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(container.querySelector('.flex.mt-2')).toBeTruthy()
  })

  it('adds spacing when same-sender messages are 30+ seconds apart', () => {
    const messages = [msg('1', 'u1', '2026-05-24T10:00:00.000Z'), msg('2', 'u1', '2026-05-24T10:00:31.000Z')]
    const { container } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(container.querySelector('.flex.mt-2')).toBeTruthy()
  })

  it('does not add spacing when same-sender messages are within 30 seconds', () => {
    const messages = [msg('1', 'u1', '2026-05-24T10:00:00.000Z'), msg('2', 'u1', '2026-05-24T10:00:10.000Z')]
    const { container } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(container.querySelector('.flex.mt-2')).toBeNull()
  })

  it('does not add spacing when a timestamp is shown (timestamp provides separation)', () => {
    const messages = [
      msg('1', 'u1', '2026-05-24T10:00:00.000Z'),
      msg('2', 'u2', '2026-05-24T13:00:00.000Z'), // 3h later, different sender
    ]
    const { container } = render(<MessageThread messages={messages} currentUserId="u1" />)
    // timestamp shown → addSpace suppressed regardless of sender change
    expect(container.querySelector('.flex.mt-2')).toBeNull()
  })
})

describe('MessageThread group sender names', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  const groupParticipants = [alice, bob, carol]

  it('shows sender name above the first message in a run from another participant', () => {
    const messages = [msg('1', 'u2', '2026-05-24T10:00:00.000Z')]
    const { getByText } = render(
      <MessageThread messages={messages} currentUserId="u1" participants={groupParticipants} />
    )
    expect(getByText('bob')).toBeTruthy()
  })

  it('shows avatar on the first message in a run from another participant', () => {
    const messages = [msg('1', 'u2', '2026-05-24T10:00:00.000Z')]
    const { container } = render(
      <MessageThread messages={messages} currentUserId="u1" participants={groupParticipants} />
    )
    expect(container.querySelector('img[alt="bob"]')).toBeTruthy()
  })

  it('does not show sender name on continuation messages from the same sender', () => {
    const messages = [msg('1', 'u2', '2026-05-24T10:00:00.000Z'), msg('2', 'u2', '2026-05-24T10:00:05.000Z')]
    const { getAllByText } = render(
      <MessageThread messages={messages} currentUserId="u1" participants={groupParticipants} />
    )
    expect(getAllByText('bob')).toHaveLength(1)
  })

  it('does not show sender name for own messages', () => {
    const messages = [msg('1', 'u1', '2026-05-24T10:00:00.000Z')]
    const { queryByText } = render(
      <MessageThread messages={messages} currentUserId="u1" participants={groupParticipants} />
    )
    expect(queryByText('alice')).toBeNull()
  })

  it('shows a new sender name after a run break', () => {
    const messages = [
      msg('1', 'u2', '2026-05-24T10:00:00.000Z'),
      msg('2', 'u2', '2026-05-24T10:00:05.000Z'),
      msg('3', 'u3', '2026-05-24T10:00:10.000Z'),
    ]
    const { getByText, getAllByText } = render(
      <MessageThread messages={messages} currentUserId="u1" participants={groupParticipants} />
    )
    expect(getAllByText('bob')).toHaveLength(1)
    expect(getByText('carol')).toBeTruthy()
  })

  it('does not show sender names in a 1-on-1 conversation', () => {
    const messages = [msg('1', 'u2', '2026-05-24T10:00:00.000Z')]
    const { queryByText } = render(<MessageThread messages={messages} currentUserId="u1" participants={[bob]} />)
    expect(queryByText('bob')).toBeNull()
  })

  it('does not show sender names when participants prop is omitted', () => {
    const messages = [msg('1', 'u2', '2026-05-24T10:00:00.000Z')]
    const { queryByText } = render(<MessageThread messages={messages} currentUserId="u1" />)
    expect(queryByText('bob')).toBeNull()
  })
})

describe('MessageThread older messages', () => {
  it('stops the spinner when loading them fails, and retries on request', async () => {
    const onLoadMore = vi.fn().mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue(undefined)
    render(<MessageThread messages={[]} currentUserId="u1" hasMore onLoadMore={onLoadMore} />)

    await act(async () => {
      fireEvent.scroll(screen.getByTestId('message-thread'))
    })
    expect(screen.queryByTestId('load-more-spinner')).toBeNull()
    fireEvent.scroll(screen.getByTestId('message-thread'))
    expect(onLoadMore).toHaveBeenCalledTimes(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'retry' }))
    })
    expect(onLoadMore).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('MessageThread announcements', () => {
  const message = (id: string, senderId: string, body: string): Message => ({
    id,
    conversationId: 'c1',
    senderId,
    body,
    createdAt: '2026-01-01T00:00:00.000Z',
    cursor: id,
  })

  it('announces a new message from someone else, but not history, my own, or a switch', () => {
    const history = [message('m1', 'u2', 'old')]
    const view = render(<MessageThread messages={history} currentUserId="u1" />)
    const live = () => view.container.querySelector('[aria-live="polite"]')!.textContent
    expect(live()).toBe('')

    const mine = [...history, message('m2', 'u1', 'mine')]
    view.rerender(<MessageThread messages={mine} currentUserId="u1" />)
    expect(live()).toBe('')

    view.rerender(<MessageThread messages={[...mine, message('m3', 'u2', 'fresh')]} currentUserId="u1" />)
    expect(live()).toBe('fresh')

    view.rerender(<MessageThread messages={[message('x1', 'u3', 'elsewhere')]} currentUserId="u1" />)
    expect(live()).toBe('fresh')
  })
})

describe('MessageThread — following new messages', () => {
  const scroll = vi.mocked(window.HTMLElement.prototype.scrollIntoView)
  beforeEach(cleanup)
  const msg = (id: string, senderId: string) => ({
    id,
    conversationId: 'c1',
    senderId,
    body: id,
    createdAt: '2026-01-01T00:00:00Z',
    cursor: id,
  })

  // jsdom has no layout, so say how tall the thread is and where the reader is.
  function place(el: HTMLElement, scrollTop: number, scrollHeight: number) {
    Object.defineProperties(el, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: scrollHeight },
      scrollTop: { configurable: true, writable: true, value: scrollTop },
    })
  }

  function setup() {
    const view = render(<MessageThread messages={[msg('m1', 'them')]} currentUserId="me" />)
    const thread = screen.getByTestId('message-thread')
    place(thread, 500, 1000)
    fireEvent.scroll(thread)
    scroll.mockClear()
    const add = (senderId: string) =>
      view.rerender(<MessageThread messages={[msg('m1', 'them'), msg('m2', senderId)]} currentUserId="me" />)
    return { thread, add }
  }

  it('follows a tall message when the reader was at the bottom', () => {
    const { thread, add } = setup()
    place(thread, 500, 1300)

    add('them')

    expect(scroll).toHaveBeenCalled()
  })

  it.each([
    ['stays put for someone else', 'them', 0],
    ['follows your own', 'me', 1],
  ])('when scrolled up, %s', (_name, senderId, calls) => {
    const { thread, add } = setup()
    place(thread, 100, 1000)
    fireEvent.scroll(thread)

    add(senderId)

    expect(scroll).toHaveBeenCalledTimes(calls)
  })
})
