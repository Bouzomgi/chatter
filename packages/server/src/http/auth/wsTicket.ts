import { issueWsTicket } from '../../lib/auth.js'
import { json } from '../../lib/http.js'
import { withAuth } from '../../lib/withAuth.js'

// The WebSocket handshake can't carry the httpOnly session cookie, so the client
// fetches this token just before connecting. It travels in a URL (logs, history),
// hence short-lived (60s); it only opens a socket, but isn't single-use.
export const handler = withAuth(async (_event, auth) => {
  // The WebSocket API isn't behind CloudFront (see ChatterStack), so the URL
  // comes from here rather than the client build.
  return json(200, { token: issueWsTicket(auth.userId), url: process.env.WS_URL })
})
