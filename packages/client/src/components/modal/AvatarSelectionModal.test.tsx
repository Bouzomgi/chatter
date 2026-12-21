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
    expect((options[4] as HTMLImageElement).src).toContain('/avatars/4.png')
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
})
