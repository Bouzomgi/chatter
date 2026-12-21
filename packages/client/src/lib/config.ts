// The REST API is served from the client's own origin: CloudFront forwards
// /api/* to the HTTP API (see ChatterStack). Same-origin is what lets the
// httpOnly SameSite=Strict session cookie work — a cookie set by a different
// site's API would be rejected — and it makes CORS moot.
//
// The WebSocket URL isn't configured here: /auth/ws-ticket returns it along
// with the one-time ticket (see lib/socket.ts).
//
// VITE_API_URL stays as an optional override for pointing a build at some
// other backend, but a cross-site backend won't hold a login session.
export const API_BASE_URL = import.meta.env.VITE_API_URL || '/api'
