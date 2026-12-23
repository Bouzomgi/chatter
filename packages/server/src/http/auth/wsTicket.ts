import { issueWsTicket } from '../../lib/auth.js'
import { json } from '../../lib/http.js'
import { withAuth } from '../../lib/withAuth.js'

// The WebSocket handshake can't carry the httpOnly session cookie the way a
// normal REST call does — client JS can't read it to put it in the
// connection URL, and even if it could, the WebSocket API lives on a
// different default domain than the HTTP API. This issues a short-lived
// token instead: the client fetches one (authenticated by the cookie, like
// any other REST call) immediately before opening the socket, and it's
// used straight away. Short-lived because it travels in a URL — visible in
// logs, browser history — unlike the cookie it's standing in for. It is
// scoped to opening a socket (it is not accepted as a session token) but is
// not single-use: it can be replayed until its 60 seconds run out.
export const handler = withAuth(async (_event, auth) => {
  // `url` is where to connect: the WebSocket API is reached directly rather
  // than through CloudFront (which rejects the upgrade; see ChatterStack), and
  // a browser doesn't apply cookie or CORS rules to a WebSocket, so it can
  // live on its own host. Telling the client here also means the client build
  // doesn't need the backend's URL.
  return json(200, { token: issueWsTicket(auth.userId), url: process.env.WS_URL })
})
