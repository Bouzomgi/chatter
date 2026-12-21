// The API is served from the client's own origin: CloudFront routes /api/* to
// the HTTP API and /ws to the WebSocket API (see ChatterStack). Same-origin is
// what lets the httpOnly SameSite=Strict session cookie work — a cookie set
// by a different site's API would be rejected — and it makes CORS moot.
//
// VITE_API_URL / VITE_WS_URL stay as optional overrides for pointing a build
// at some other backend, but a cross-site backend won't hold a login session.
function defaultWsUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${window.location.host}/ws`
}

export const API_BASE_URL = import.meta.env.VITE_API_URL || '/api'
export const WS_BASE_URL = import.meta.env.VITE_WS_URL || defaultWsUrl()
