import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import MessageInput from './MessageInput.js'

afterEach(cleanup)

// The page holds the text; this stands in for it.
function Input(props: Pick<ComponentProps<typeof MessageInput>, 'onSend' | 'connected'>) {
  const [value, setValue] = useState('')
  return <MessageInput value={value} onChange={setValue} {...props} />
}

describe('MessageInput', () => {
  it('renders the message input field', () => {
    render(<Input onSend={vi.fn()} connected />)
    expect(screen.getByPlaceholderText('message')).toBeDefined()
  })

  it('calls onSend with the trimmed text on Enter', () => {
    const onSend = vi.fn()
    render(<Input onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.change(input, { target: { value: '  hello  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('hello')
  })

  it('does not call onSend when input is empty', () => {
    const onSend = vi.fn()
    render(<Input onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('does not call onSend when input is only whitespace', () => {
    const onSend = vi.fn()
    render(<Input onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('does not call onSend on non-Enter keys', () => {
    const onSend = vi.fn()
    render(<Input onSend={onSend} connected />)
    const input = screen.getByPlaceholderText('message')
    fireEvent.change(input, { target: { value: 'hello' } })
    fireEvent.keyDown(input, { key: 'a' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('limits the length to what the server accepts', () => {
    render(<Input onSend={vi.fn()} connected />)
    expect((screen.getByPlaceholderText('message') as HTMLInputElement).maxLength).toBe(4000)
  })

  it('says it is reconnecting only after being disconnected for a moment', () => {
    vi.useFakeTimers()
    const view = render(<Input onSend={vi.fn()} connected={false} />)
    expect(screen.queryByRole('status')).toBeNull()

    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('status').textContent).toBe('reconnecting…')

    view.rerender(<Input onSend={vi.fn()} connected />)
    expect(screen.queryByRole('status')).toBeNull()
    vi.useRealTimers()
  })

  it('sends with the send button, which is disabled when there is nothing to send', () => {
    const onSend = vi.fn()
    render(<Input onSend={onSend} connected />)
    const button = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)

    fireEvent.change(screen.getByPlaceholderText('message'), { target: { value: ' hi ' } })
    fireEvent.click(button)
    expect(onSend).toHaveBeenCalledWith('hi')
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    'does not send on the Enter that ends input composition (%o)',
    (composing) => {
      const onSend = vi.fn()
      render(<Input onSend={onSend} connected />)
      const input = screen.getByPlaceholderText('message')
      fireEvent.change(input, { target: { value: 'にほん' } })
      fireEvent.keyDown(input, { key: 'Enter', ...composing })
      expect(onSend).not.toHaveBeenCalled()
    }
  )
})
