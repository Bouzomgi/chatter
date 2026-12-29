import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import App from './App.js'
import { setSessionHint } from './lib/sessionHint.js'

beforeEach(() => {
  localStorage.clear()
  window.history.pushState({}, '', '/login')
  // /auth/me never answers
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('login page while /auth/me is unanswered', () => {
  it('shows the form when there is no session hint', () => {
    render(<App />)
    expect(screen.getByPlaceholderText('username')).toBeTruthy()
  })

  it('waits when there is a session hint', () => {
    setSessionHint('u1')
    render(<App />)
    expect(screen.queryByPlaceholderText('username')).toBeNull()
  })
})
