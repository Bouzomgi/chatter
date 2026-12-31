import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { User } from '@chatter/shared'
import { API_BASE_URL } from '../lib/config.js'
import { fetchWithRetry } from '../lib/fetchWithRetry.js'
import { onSessionChangedElsewhere, setSessionHint } from '../lib/sessionHint.js'

interface AuthState {
  user: User | null
  loading: boolean
  setUser: (user: User | null) => void
}

const AuthContext = createContext<AuthState>({ user: null, loading: true, setUser: () => {} })

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  // Login and register can finish while /auth/me is still in flight, and its
  // older answer must not overwrite theirs.
  const superseded = useRef(false)

  const setUser = useCallback((next: User | null) => {
    superseded.current = true
    setSessionHint(next?.id ?? null)
    setUserState(next)
    setLoading(false)
  }, [])

  // Every tab shares the cookie, so start over when another one changes it.
  useEffect(() => onSessionChangedElsewhere(() => window.location.reload()), [])

  useEffect(() => {
    fetchWithRetry(`${API_BASE_URL}/auth/me`, { credentials: 'include' })
      .then(async (res) => {
        const data: User | null = res.ok ? await res.json() : null
        if (superseded.current) return
        setUserState(data)
        // Other failures say nothing about the session, so they leave the hint.
        if (res.ok || res.status === 401) setSessionHint(data?.id ?? null)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  return <AuthContext.Provider value={{ user, loading, setUser }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}
