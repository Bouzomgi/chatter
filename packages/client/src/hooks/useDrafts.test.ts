import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useDrafts } from './useDrafts.js'

afterEach(cleanup)

type Send = Parameters<typeof useDrafts>[1]

function setup(onSend: Send, key = 'c1') {
  return renderHook(({ key }) => useDrafts(key, onSend), { initialProps: { key } })
}

describe('useDrafts', () => {
  it('keeps a separate draft for each conversation', () => {
    const { result, rerender } = setup(vi.fn<Send>())
    act(() => result.current.setDraft('for one'))

    rerender({ key: 'c2' })
    expect(result.current.draft).toBe('')
    act(() => result.current.setDraft('for two'))

    rerender({ key: 'c1' })
    expect(result.current.draft).toBe('for one')
  })

  it('clears a draft once sent, and keeps it if not', async () => {
    const onSend = vi.fn<Send>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const { result } = setup(onSend)
    act(() => result.current.setDraft('hello'))

    await act(() => result.current.send('hello'))
    expect(result.current.draft).toBe('hello')

    await act(() => result.current.send('hello'))
    expect(result.current.draft).toBe('')
  })

  it('sends once while a send is in flight', async () => {
    let finish!: (sent: boolean) => void
    const onSend = vi.fn<Send>(() => new Promise((resolve) => (finish = resolve)))
    const { result } = setup(onSend, 'new')
    act(() => result.current.setDraft('hello'))

    await act(async () => {
      void result.current.send('hello')
      void result.current.send('hello')
      finish(true)
    })

    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('moves the draft to the new conversation when the send then fails', async () => {
    const onSend = vi.fn<Send>(async (_body, onConversation) => {
      onConversation('c9')
      return false
    })
    const { result, rerender } = setup(onSend, 'new')
    act(() => result.current.setDraft('hello'))

    await act(() => result.current.send('hello'))
    rerender({ key: 'c9' })

    expect(result.current.draft).toBe('hello')
  })
})
