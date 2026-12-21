import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import UserItem from './UserItem.js'

vi.mock('../../lib/avatars.js', () => ({
  getAvatarSrc: (index: number) => `/avatars/${index}.png`,
}))

afterEach(cleanup)

const user = { id: 'u1', username: 'alice', avatarIndex: 3 }

describe('UserItem', () => {
  it('renders the username', () => {
    render(<UserItem user={user} selected={false} onClick={vi.fn()} />)
    expect(screen.getByText('alice')).toBeDefined()
  })

  it('renders avatar with correct src', () => {
    render(<UserItem user={user} selected={false} onClick={vi.fn()} />)
    const img = screen.getByAltText('alice') as HTMLImageElement
    expect(img.src).toContain('/avatars/3.png')
  })

  it('calls onClick when clicked', () => {
    const onClick = vi.fn()
    render(<UserItem user={user} selected={false} onClick={onClick} />)
    fireEvent.click(screen.getByTestId('user-item'))
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('can be activated from the keyboard with Enter or Space', () => {
    const onClick = vi.fn()
    render(<UserItem user={user} selected={false} onClick={onClick} />)
    const item = screen.getByTestId('user-item')

    fireEvent.keyDown(item, { key: 'Enter' })
    fireEvent.keyDown(item, { key: ' ' })
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('ignores other keys', () => {
    const onClick = vi.fn()
    render(<UserItem user={user} selected={false} onClick={onClick} />)

    fireEvent.keyDown(screen.getByTestId('user-item'), { key: 'a' })
    fireEvent.keyDown(screen.getByTestId('user-item'), { key: 'Tab' })
    expect(onClick).not.toHaveBeenCalled()
  })

  it('shows a checkmark and aria-pressed only when selected', () => {
    const { rerender } = render(<UserItem user={user} selected={false} onClick={vi.fn()} />)
    expect(screen.getByTestId('user-item').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByTestId('user-item').querySelector('svg')).toBeNull()

    rerender(<UserItem user={user} selected={true} onClick={vi.fn()} />)
    expect(screen.getByTestId('user-item').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('user-item').querySelector('svg')).not.toBeNull()
  })

  it('has an accessible name that says who it starts a chat with', () => {
    render(<UserItem user={user} selected={false} onClick={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Start chat with alice' })).toBeDefined()
  })
})
