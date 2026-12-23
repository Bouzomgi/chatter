import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { User } from '@chatter/shared'
import { API_BASE_URL } from '../lib/config.js'
import { hasSessionHint, setSessionHint } from '../lib/sessionHint.js'

interface AuthState {
  user: User | null
  loading: boolean
  setUser: (user: User | null) => void
}

const AuthContext = createContext<AuthState>({ user: null, loading: true, setUser: () => {} })

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(null)
  // Only wait on /auth/me when this browser probably has a session. Otherwise
  // show the guest pages immediately (see sessionHint.ts) and check quietly.
  const [loading, setLoading] = useState(hasSessionHint)

  const setUser = useCallback((next: User | null) => {
    setSessionHint(next !== null)
    setUserState(next)
  }, [])

  useEffect(() => {
    fetch(`${API_BASE_URL}/auth/me`, { credentials: 'include' })
      .then(res => (res.ok ? res.json() : null))
      .then((data: User | null) => setUser(data))
      .catch(() => setUserState(null))
      .finally(() => setLoading(false))
  }, [setUser])

  return <AuthContext.Provider value={{ user, loading, setUser }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}
