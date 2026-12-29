# Browser E2E tests

Playwright tests in `browser/` that drive real Chromium against a **deployed non-prod stack** (staging). Each test registers its own throwaway users (`e2e-<label>-<unique id>`), so they can be run any number of times and never touch existing accounts. See `README.md` for how to run them.

These cover journeys that cross client, API, database and WebSocket. UI details (validation, formatting) belong in the client's unit tests, not here. The exception is whether a page fits a phone screen, which needs a real browser to measure.

Shared helpers are in `browser/helpers.ts`. `createSessions(browser, 'a', 'b', ...)` registers several users, each in its own browser context. The new-chat list loads a page of people at a time, so `startConversation` scrolls it until the person is loaded.

## `messaging.spec.ts`

| Test | What it checks |
|---|---|
| A message persists and the recipient can read it | A starts a chat with B and sends a message. After B reloads, B finds it in the conversation. |
| Messages in an existing conversation arrive live, both directions | After both reload, A's message shows up for B without a reload, and B's reply shows up for A. |
| A brand-new conversation delivers replies live without a reload | Neither user reloads. A starts a conversation; B's list picks it up live (creating it joins both users' open sockets), B opens it, sees the first message, replies, and A receives the reply. |

## `auth.spec.ts`

| Test | What it checks |
|---|---|
| Stays logged in across a reload | After registering and reloading, the user is still logged in (cookie stored and sent, `/auth/me` works). |
| Log out, then log back in | Logging out ends the session (protected pages redirect to login); the same user can log in again. |
| Login matches the username's casing | Registering, logging out, then logging in with the username in a different casing reaches the same account. Login is by username only. |
| Wrong password | Shows "Invalid credentials", stays on login, and no session is created. |
| Username or email taken | Registering the same details again shows "username or email taken". |
| Username case | A username that differs from an existing one only in case shows "username or email taken". |
| Weak password rejected | Registering with a too-short password shows the server's reason and stays on the register page. |
| Logged out, protected pages redirect to login | `/` and `/settings` send an anonymous visitor to `/login`. |
| Logged in, guest pages redirect to the chat | `/login` and `/register` send a logged-in user to `/`. |
| Unknown route | An unknown path is served by the app (CloudFront's SPA fallback) and lands on login, not a CDN error page. |

## `conversations.spec.ts`

| Test | What it checks |
|---|---|
| Unread message and tab title | While B views another conversation, A's message sets the tab title to `chatter!!!` and marks A's conversation unread. Opening it clears both, and stays cleared after a reload (saved on the server). |
| Reconnect after a dropped connection | B's WebSocket is closed by the test (via a pass-through proxy, so it still talks to the real server) and reconnecting is refused while A sends a message. Once allowed, the client reconnects on its own, shows the missed message in the open conversation, and a message sent afterward arrives live. |
| Group conversation | A starts a chat with B and C. After reloading, a message from A reaches both, and a reply from B reaches A and C. |

## `phone.spec.ts`

| Test | What it checks |
|---|---|
| The header and forms fit a phone screen | At an iPhone SE's size, login, settings and the avatar picker are fully on screen with no sideways scrolling. |
| A phone shows the list or a conversation | At the same size, starting a chat shows the conversation alone, with the message and message box fully on screen. The back button returns to the list, and a reload starts there. |

## `settings.spec.ts`

| Test | What it checks |
|---|---|
| Changed avatar is saved and visible to others | A picks a different avatar and saves. It survives a reload (`/settings`), and B sees it on A's entry in their conversation list. |

## `scroll.spec.ts`

Seeds a conversation of 25 messages through the API (`seed.ts`), so the thread overflows the screen, then checks the reader's view in a real browser.

| Test | What it checks |
|---|---|
| Opens at the most recent message | The latest message is in view, the oldest has scrolled off, and the thread is at the bottom. |
| New message while at the bottom | A live message appears in view and the thread stays at the bottom. |
| New message while scrolled up | With the reader scrolled to the middle, a live message arrives but the scroll position doesn't move. |

