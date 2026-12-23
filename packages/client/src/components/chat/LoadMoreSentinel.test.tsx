import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import LoadMoreSentinel from './LoadMoreSentinel.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Stands in for IntersectionObserver, which jsdom lacks; tests choose when the sentinel is "on screen".
const observers: FakeObserver[] = []
class FakeObserver {
  disconnected = false
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {
    observers.push(this)
  }
  observe() {}
  disconnect() {
    this.disconnected = true
  }
  report(isIntersecting: boolean) {
    this.callback([{ isIntersecting }])
  }
}

function setup() {
  observers.length = 0
  vi.stubGlobal('IntersectionObserver', FakeObserver)
}

describe('LoadMoreSentinel', () => {
  it('asks for the next page when it scrolls into view', () => {
    setup()
    const onVisible = vi.fn()
    render(<LoadMoreSentinel loaded={20} onVisible={onVisible} />)

    observers[0].report(false)
    expect(onVisible).not.toHaveBeenCalled()
    observers[0].report(true)
    expect(onVisible).toHaveBeenCalledOnce()
  })

  it('looks again when more items have loaded, so a short page still triggers the next', () => {
    setup()
    const onVisible = vi.fn()
    const { rerender } = render(<LoadMoreSentinel loaded={20} onVisible={onVisible} />)

    rerender(<LoadMoreSentinel loaded={40} onVisible={onVisible} />)

    expect(observers).toHaveLength(2)
    expect(observers[0].disconnected).toBe(true)
  })

  it('does not re-observe on an ordinary re-render', () => {
    setup()
    const { rerender } = render(<LoadMoreSentinel loaded={20} onVisible={vi.fn()} />)

    rerender(<LoadMoreSentinel loaded={20} onVisible={vi.fn()} />)

    expect(observers).toHaveLength(1)
  })

  it('calls the latest onVisible, not the one from when it mounted', () => {
    setup()
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<LoadMoreSentinel loaded={20} onVisible={first} />)
    rerender(<LoadMoreSentinel loaded={20} onVisible={second} />)

    observers[0].report(true)

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledOnce()
  })

  it('stops observing when removed', () => {
    setup()
    const { unmount } = render(<LoadMoreSentinel loaded={20} onVisible={vi.fn()} />)

    unmount()

    expect(observers[0].disconnected).toBe(true)
  })

  it('renders nothing visible and does not fail without IntersectionObserver', () => {
    const { getByTestId } = render(<LoadMoreSentinel loaded={20} onVisible={vi.fn()} />)

    expect(getByTestId('load-more').getAttribute('aria-hidden')).toBe('true')
  })
})
