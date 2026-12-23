import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import BuildLabel from './BuildLabel.js'

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('BuildLabel', () => {
  it('shows the short commit when the build has one', () => {
    vi.stubEnv('VITE_COMMIT_SHA', '0123456789abcdef0123456789abcdef01234567')
    render(<BuildLabel />)
    expect(screen.getByTestId('build-label').textContent).toBe('0123456')
  })

  it('renders nothing when the build has no commit', () => {
    vi.stubEnv('VITE_COMMIT_SHA', '')
    const { container } = render(<BuildLabel />)
    expect(container.firstChild).toBeNull()
  })
})
