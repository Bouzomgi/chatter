// A hint, not a credential: "this browser had a session last time". The real
// session is the HttpOnly cookie, which scripts can't see, so on a fresh load
// the app can't know whether someone is logged in until /auth/me answers.
// Without a hint, a visitor who has never logged in (or logged out) would sit
// on a blank page waiting for an answer that's always "no". With one, the app
// can show the login form right away and still check in the background.
const KEY = 'chatter:session'

export function hasSessionHint(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setSessionHint(present: boolean): void {
  try {
    if (present) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch {
    // Storage blocked (private mode, etc.): fall back to waiting on /auth/me.
  }
}
