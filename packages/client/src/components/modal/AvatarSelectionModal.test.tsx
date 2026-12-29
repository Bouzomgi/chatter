import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import AvatarSelectionModal from './AvatarSelectionModal.js'

vi.mock('../../lib/avatars.js', () => ({
  getAvatarSrc: (index: number) => `/avatars/${index}.png`,
}))

afterEach(cleanup)

describe('AvatarSelectionModal', () => {
  it('offers all nine avatars', () => {
    render(<AvatarSelectionModal onSelect={vi.fn()} onClose={vi.fn()} />)

    const options = screen.getAllByTestId(/^avatar-option-/)
    expect(options).toHaveLength(9)
    expect(screen.getByRole('button', { name: 'avatar 5' })).toBe(options[4])
    expect((screen.getByAltText('avatar 5') as HTMLImageElement).src).toContain('/avatars/4.png')
  })

  it('reports the index of the avatar that was clicked', () => {
    const onSelect = vi.fn()
    render(<AvatarSelectionModal onSelect={onSelect} onClose={vi.fn()} />)

    fireEvent.click(screen.getByTestId('avatar-option-6'))

    expect(onSelect).toHaveBeenCalledWith(6)
  })

  it('closes from the close button', () => {
    const onClose = vi.fn()
    render(<AvatarSelectionModal onSelect={vi.fn()} onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'close' }))

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes when the backdrop is clicked, but not when the dialog itself is', () => {
    const onClose = vi.fn()
    render(<AvatarSelectionModal onSelect={vi.fn()} onClose={onClose} />)

    fireEvent.click(screen.getByTestId('avatar-selection-modal'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('avatar-selection-modal').parentElement!)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('is a dialog that takes focus, closes on Escape, and gives focus back', () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const onClose = vi.fn()
    const view = render(<AvatarSelectionModal onSelect={vi.fn()} onClose={onClose} />)

    expect(screen.getByRole('dialog', { name: 'choose an avatar' })).toBeDefined()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'avatar 1' }))

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()

    view.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('keeps Tab inside the dialog', () => {
    render(<AvatarSelectionModal onSelect={vi.fn()} onClose={vi.fn()} />)
    const close = screen.getByRole('button', { name: 'close' })
    const last = screen.getByRole('button', { name: 'avatar 9' })

    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(close)

    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })
})
