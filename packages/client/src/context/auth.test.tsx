import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup, waitFor } from '@testing-library/react'
import { AuthProvider, useAuth } from './auth.js'
import type { User } from '@chatter/shared'
import { hasSessionHint, setSessionHint } from '../lib/sessionHint.js'

const bob: User = { id: '2', username: 'bob', email: 'b@example.com', avatarIndex: 1, createdAt: '' }

function Consumer() {
  const { user, loading, setUser } = useAuth()
  return (
    <div>
      <span data-testid="loading">{loading ? 'loading' : 'done'}</span>
      <span data-testid="user">{user ? user.username : 'none'}</span>
      <button onClick={() => setUser(bob)}>set bob</button>
      <button onClick={() => setUser(null)}>clear user</button>
    </div>
  )
}

function renderAuth() {
  render(
    <AuthProvider>
      <Consumer />
    </AuthProvider>
  )
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  cleanup()
})

describe('AuthProvider', () => {
  it('sets and clears the session hint with setUser', () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    renderAuth()
    act(() => screen.getByRole('button', { name: 'set bob' }).click())
    expect(hasSessionHint()).toBe(true)
    act(() => screen.getByRole('button', { name: 'clear user' }).click())
    expect(hasSessionHint()).toBe(false)
  })

  it.each([
    [401, false],
    [500, true],
  ])('after /auth/me answers %i, keeps the hint: %s', async (status, kept) => {
    setSessionHint(true)
    fetchMock.mockResolvedValueOnce({ ok: false, status })
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('done'))
    expect(hasSessionHint()).toBe(kept)
  })

  it('keeps the hint when /auth/me gets no answer', async () => {
    setSessionHint(true)
    fetchMock.mockRejectedValueOnce(new TypeError('Network error'))
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('done'))
    expect(hasSessionHint()).toBe(true)
  })

  it('ignores a late /auth/me answer after setUser', async () => {
    let answer!: (res: unknown) => void
    fetchMock.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    renderAuth()
    act(() => screen.getByRole('button', { name: 'set bob' }).click())
    await act(async () => answer({ ok: false, status: 401 }))
    expect(screen.getByTestId('user').textContent).toBe('bob')
    expect(hasSessionHint()).toBe(true)
  })

  it('starts in loading state with no user', () => {
    fetchMock.mockReturnValue(new Promise(() => {})) // never resolves
    renderAuth()
    expect(screen.getByTestId('loading').textContent).toBe('loading')
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('sets the user and finishes loading when /auth/me returns ok', async () => {
    const alice: User = { id: '1', username: 'alice', email: 'a@example.com', avatarIndex: 0, createdAt: '' }
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => alice })
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('done'))
    expect(screen.getByTestId('user').textContent).toBe('alice')
  })

  it('leaves user null and finishes loading when /auth/me returns non-ok', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 })
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('done'))
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('leaves user null and finishes loading when fetch throws', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network error'))
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('done'))
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('setUser updates the displayed user', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false })
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('done'))
    act(() => {
      screen.getByRole('button', { name: 'set bob' }).click()
    })
    expect(screen.getByTestId('user').textContent).toBe('bob')
  })

  it('setUser(null) clears the user', async () => {
    const alice: User = { id: '1', username: 'alice', email: 'a@example.com', avatarIndex: 0, createdAt: '' }
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => alice })
    renderAuth()
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice'))
    act(() => {
      screen.getByRole('button', { name: 'clear user' }).click()
    })
    expect(screen.getByTestId('user').textContent).toBe('none')
  })
})
