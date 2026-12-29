import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import MessageInput from './MessageInput.js'

afterEach(cleanup)

describe('MessageInput', () => {
  it('renders the message input field', () => {
    render(<MessageInput onSend={vi.fn()} connected />)
    expect(screen.getByPlaceholderText('message')).toBeDefined()
  })

  it('calls onSend with trimmed text and clears input on Enter', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<MessageInput onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message') as HTMLInputElement
    fireEvent.change(input, { target: { value: '  hello  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('hello')
    await waitFor(() => expect(input.value).toBe(''))
  })

  it('does not call onSend when input is empty', () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<MessageInput onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('does not call onSend when input is only whitespace', () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<MessageInput onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('does not call onSend on non-Enter keys', () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<MessageInput onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.change(input, { target: { value: 'hello' } })
    fireEvent.keyDown(input, { key: 'a' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps the text when the message was not sent', async () => {
    const onSend = vi.fn().mockResolvedValue(false)
    render(<MessageInput onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'hello' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(input.value).toBe('hello')
  })

  it('limits the length to what the server accepts', () => {
    render(<MessageInput onSend={vi.fn()} connected />)
    expect((screen.getByPlaceholderText('message') as HTMLInputElement).maxLength).toBe(4000)
  })

  it('says it is reconnecting only after being disconnected for a moment', () => {
    vi.useFakeTimers()
    const view = render(<MessageInput onSend={vi.fn()} connected={false} />)
    expect(screen.queryByRole('status')).toBeNull()

    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('status').textContent).toBe('Reconnecting…')

    view.rerender(<MessageInput onSend={vi.fn()} connected />)
    expect(screen.queryByRole('status')).toBeNull()
    vi.useRealTimers()
  })
})
