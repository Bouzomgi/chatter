// The REST API is on the client's own origin (CloudFront forwards /api/*; see
// ChatterStack), which is what lets the SameSite=Strict session cookie work.
// The WebSocket URL comes from /auth/ws-ticket.
//
// VITE_API_URL overrides it, but a cross-site backend won't hold a login session.
export const API_BASE_URL = import.meta.env.VITE_API_URL || '/api'
