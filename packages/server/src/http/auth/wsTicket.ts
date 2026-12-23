import { issueWsTicket } from '../../lib/auth.js'
import { json } from '../../lib/http.js'
import { withAuth } from '../../lib/withAuth.js'

// The WebSocket handshake can't carry the httpOnly session cookie (client JS
// can't read it, and the WebSocket API is on a different domain), so the client
// fetches this short-lived token just before connecting. Short-lived because it
// travels in a URL (logs, history). It only opens a socket (not accepted as a
// session token) but isn't single-use: it can be replayed for its 60 seconds.
export const handler = withAuth(async (_event, auth) => {
  // The WebSocket API is reached directly, not through CloudFront (which
  // rejects the upgrade; see ChatterStack). Returning the URL here keeps it out
  // of the client build.
  return json(200, { token: issueWsTicket(auth.userId), url: process.env.WS_URL })
})
