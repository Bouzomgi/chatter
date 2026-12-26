// "This browser probably has a session." The session cookie is HttpOnly, so this
// is all the app can check before /auth/me answers. It only decides whether to
// wait for that answer: it is not a credential.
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

export function setSessionHint(present: boolean): void {
  try {
    if (present) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch {
    // Nothing to do: see above.
  }
}
