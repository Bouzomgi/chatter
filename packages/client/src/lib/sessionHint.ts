// "This browser probably has a session." The session cookie is HttpOnly, so this
// is all the app can check before /auth/me answers. It only decides whether to
// wait for that answer: it is not a credential. It holds the user's id, so that
// other tabs can tell a login as someone else from no change.
const KEY = 'chatter:session'

// Storage can throw when the browser blocks it. Without a hint the guest pages
// just render without waiting.
export function hasSessionHint(): boolean {
  try {
    return localStorage.getItem(KEY) !== null
  } catch {
    return false
  }
}

export function setSessionHint(userId: string | null): void {
  try {
    if (userId !== null) localStorage.setItem(KEY, userId)
    else localStorage.removeItem(KEY)
  } catch {
    // Nothing to do: see above.
  }
}

// Runs `onChange` when another tab logs out or in. Returns the unsubscribe.
export function onSessionChangedElsewhere(onChange: () => void): () => void {
  // `storage` only fires in the other tabs. A null key means storage was cleared.
  function listener(event: StorageEvent) {
    if (event.key === KEY || event.key === null) onChange()
  }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}
