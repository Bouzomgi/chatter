# Architecture

Chatter is a serverless chat app: a static React client, a REST API, and a WebSocket API, all backed by DynamoDB. There are no servers, VPCs, or containers; everything is pay-per-use. Infrastructure is a single CDK stack (`packages/server/lib/chatter-stack.ts`).

For workflow and roadmap see `CLAUDE.md`.

## System overview

```mermaid
flowchart LR
    Browser["Browser<br/>(React SPA)"]

    subgraph Edge["Static hosting"]
        CF["CloudFront"]
        S3["S3 bucket<br/>(private, OAC)"]
    end

    subgraph API["API Gateway"]
        HTTP["HTTP API<br/>REST routes"]
        WS["WebSocket API"]
    end

    subgraph Compute["Lambda (Node 24)"]
        RestFns["REST handlers<br/>auth, users, conversations"]
        WsFns["WS handlers<br/>onConnect, onDisconnect, sendMessage"]
    end

    DDB[("DynamoDB<br/>14 on-demand tables")]

    Browser -->|HTML/JS/CSS| CF --> S3
    Browser -->|fetch + cookie| HTTP --> RestFns --> DDB
    Browser <-->|wss + ticket| WS --> WsFns --> DDB
    WsFns -.->|postToConnection| WS
```

| Layer | Service | Notes |
|---|---|---|
| Client hosting | S3 + CloudFront | Bucket is private (origin access control). A CloudFront Function rewrites extensionless paths to `/index.html` so React Router deep links work. |
| Edge routing | CloudFront behavior | `/api/*` -> HTTP API (a function strips the prefix). The client and REST API are one origin, so the session cookie is first-party and there is no CORS. |
| REST | API Gateway HTTP API | One Lambda per route. Reached through the client's own origin at `/api`. |
| Realtime | API Gateway WebSocket API | Routes: `$connect`, `$disconnect`, `sendMessage`. One stage per environment (named after it), auto-deploy. |
| Compute | Lambda, Node 24 on arm64 | 10 s timeout on everything except `/health`. `register` and `login` get 1769 MB (one full vCPU) because bcrypt is CPU-bound; the other API and WebSocket functions get 512 MB, since CPU scales with memory; the rest keep the 128 MB default. Bundled as ES modules. Not in a VPC. |
| Storage | DynamoDB, on-demand | Prod's data tables are retained on stack deletion and have point-in-time recovery. Staging's tables, and the connection tables everywhere, are disposable. |

## Packages

| Package | Role |
|---|---|
| `packages/client` | React + Vite SPA. Calls `/api` (REST) on its own origin and opens a native `WebSocket` to the URL that `/api/auth/ws-ticket` returns. |
| `packages/e2e` | Smoke tests and Playwright browser tests that run against a deployed environment. |
| `packages/shared` | TypeScript types only, consumed via workspace protocol. |
| `packages/server` | CDK app (`lib/chatter-stack.ts`) and Lambda source: `src/http/*` (REST), `src/ws/*` (WebSocket), `src/lib/*` (DynamoDB access and auth helpers), plus `bin/cleanup-e2e.ts` (removes the E2E test users from staging). |

## Routes

**HTTP API**

| Method | Path | Handler | Auth |
|---|---|---|---|
| GET | `/health` | `health` | none |
| POST | `/auth/register` | `register` | none |
| POST | `/auth/login` | `login` | none |
| POST | `/auth/logout` | `logout` | cookie |
| GET | `/auth/me` | `me` | cookie |
| GET | `/auth/ws-ticket` | `wsTicket` | cookie |
| GET | `/users?limit&cursor` | `getUsers` | cookie |
| PUT | `/users/me` | `updateMe` | cookie |
| GET | `/conversations?limit&cursor` | `getConversations` | cookie |
| POST | `/conversations` | `createConversation` | cookie |
| GET | `/conversations/{id}/messages` | `getMessages` | cookie |
| PATCH | `/conversations/{id}/read` | `markRead` | cookie |

`GET /users` (alphabetical, default 30 a page, max 100) and `GET /conversations` (newest activity first, default 20, max 50) return `{ users | conversations, nextCursor }`. `nextCursor` is DynamoDB's `LastEvaluatedKey` as an opaque string, sent back as `?cursor=`, and `null` on the last page; the server rejects any cursor that isn't exactly the expected keys for that caller. The client loads the next page when the end of the sidebar list scrolls into view. `GET /conversations/{id}/messages` has its own `before` cursor.

**WebSocket API**

| Route | Handler | Purpose |
|---|---|---|
| `$connect` | `onConnect` | Verify ticket, register the connection (at most 20 open per user), join the user's conversations (at most 500, the most recently active) |
| `$disconnect` | `onDisconnect` | Remove the connection from every conversation it joined |
| `sendMessage` | `sendMessage` | Validate, persist, mark unread, fan out |

## Authentication

Two credentials are in play because browsers can't attach cookies to a WebSocket handshake the way they do for `fetch`.

```mermaid
sequenceDiagram
    participant C as Client
    participant H as HTTP API
    participant W as WebSocket API
    participant D as DynamoDB

    C->>H: POST /auth/login
    H->>D: look up user by username, verify password
    H-->>C: Set-Cookie: __Host-token=JWT (httpOnly, 7d)

    Note over C,W: Opening a socket
    C->>H: GET /auth/ws-ticket (cookie)
    H-->>C: { token: JWT (60s), url }
    C->>W: wss://...?token=<ticket>
    W->>W: onConnect verifies ticket
    W->>D: store connectionId → userId, join conversations
```

- **JSON only:** every `POST` must be `application/json`, or it gets a 415. A form on another site can't send that.
- **Session:** a 7-day HS256 JWT in an httpOnly cookie, verified by `withAuth` on every protected REST route. Logout only clears the cookie in that browser; the server keeps no session list, so a copied token stays valid until it expires (a deliberate tradeoff for now). The client can't read the cookie, so it keeps the user's id under `chatter:session` in `localStorage` while logged in; without it, the login and register pages render without waiting for `/auth/me`. Other open tabs reload when it changes, so logging out or switching accounts applies to all of them.
- **WebSocket ticket:** a 60-second JWT fetched immediately before connecting and passed as a query param. It's short-lived because URLs end up in logs and history. It carries `aud: 'ws'`, so it can't be used as a session token, and a session token can't open a socket. It isn't single-use: it can be replayed until it expires.
- **Login lockout:** 10 wrong passwords for one username lock it for 15 minutes (429), even against the right password. A successful login resets the count, and usernames with no account are counted the same way. The catch: anyone who knows a username can lock its owner out on purpose.
- **Per-message auth:** after `$connect`, the socket has no token. `sendMessage` identifies the sender by looking up `connectionId` in `ConnectionUsers`.
- Both JWTs are signed with the same secret, kept in an SSM SecureString per stage (`/chatter/<stage>/jwt-secret`). Lambdas get only the parameter's name and read the value once at cold start (top-level await, so the functions are bundled as ES modules); it never appears in the CloudFormation template or function config.

## Data model

Fourteen tables (plus three GSIs), all on-demand. DynamoDB has no unique constraints beyond the primary key, so several tables exist purely to enforce uniqueness or provide a reverse lookup.

| Table | Key | Purpose |
|---|---|---|
| `Users` | `userId` | User records. GSI `ByUsernameIndex` (`listKey` + `usernameLower`) lists every user alphabetically: all rows share one `listKey`, which is fine for a list this small written only at registration |
| `UsersByEmail` | `email` | Uniqueness guard. Written in the same transaction as `Users`. |
| `UsersByUsername` | `username` | Uniqueness guard and login lookup (login is by username). |
| `LoginAttempts` | `username` | Wrong-password count per username, expiring 15 minutes after the last one (TTL) |
| `MessageCounts` | `userId#minute` | Messages each user sent in a minute, expiring shortly after (TTL) |
| `SignupCounts` | `day` | Accounts created in a UTC day, capped (50 in prod), expiring afterwards (TTL) |
| `Conversations` | `conversationId` | Conversation metadata |
| `ConversationsByKey` | `participantSetKey` | Uniqueness guard: "does a conversation with exactly this set of people already exist?" |
| `ConversationCounts` | `userId#day` | New conversations each user started in a UTC day, capped at 50, expiring afterwards (TTL) |
| `Participants` | `conversationId` + `userId` | Membership and unread state, plus a preview (the first 200 characters) of the conversation's latest message (`latestMessage`, `lastActivityAt`) and its creation time. GSI `ByUserIndex` (`userId` + `conversationId`, keys only) answers "which conversations is this user in?"; GSI `ByActivityIndex` (`userId` + `lastActivityAt`) lists a user's conversations newest first, and leaves out conversations with no messages |
| `Messages` | `conversationId` + `sortKey` (`createdAt#messageId`) | Message history, naturally time-ordered per conversation |
| `Connections` | `conversationId` + `connectionId` | Who is listening to a conversation right now. This is the room-membership table for fan-out. |
| `ConnectionUsers` | `connectionId` | Reverse lookup. `$disconnect` and `sendMessage` only receive a `connectionId` and need to get back to a user. |
| `UserConnections` | `userId` + `connectionId` | Which sockets a user has open, so a new conversation can join the participants' existing sockets to it. |

Transactions that collide on a shared item, such as the day's sign-up counter, are retried (`lib/transact.ts`): DynamoDB cancels one of them and the SDK doesn't try it again.

The three connection tables set an `expiresAt` (3 hours) as a TTL, so rows from sockets that never sent `$disconnect` are swept up eventually.

## Realtime message flow

Delivery to a conversation is a query for who's listening plus a `postToConnection` loop, since API Gateway has no room-broadcast call.

```mermaid
sequenceDiagram
    participant A as Sender (browser)
    participant W as WebSocket API
    participant L as sendMessage Lambda
    participant D as DynamoDB
    participant B as Other participants

    A->>W: { action: "sendMessage", conversationId, body }
    W->>L: invoke
    L->>D: ConnectionUsers: connectionId → senderId
    L->>D: Participants: is sender a member?
    L->>D: Messages: put
    L->>D: Participants: record latest message, mark unread for everyone else
    L->>D: Connections: query listeners for conversation
    L->>W: postToConnection (each listener + sender)
    W-->>A: message:new
    W-->>B: message:new
    Note over L,D: A 410 (stale connection) deletes that<br/>connection from Connections and ConnectionUsers
```

Details worth knowing:

- Each user may send 60 messages a minute and 2,000 a day (UTC). The WebSocket stage as a whole is throttled to 20 requests a second (bursts of 40), shared by all users. A send over either limit is dropped, and the sender isn't told.
- Input is validated with zod: `body` is 1–4000 characters after trimming.
- The message is recorded on the conversation before it's pushed. The conversation list only has recorded conversations, and a client that receives a message for one it doesn't know refetches that list at once.
- Pushes aren't replayed. Each time the socket connects, including the first, the client refetches the conversation list and the open conversation, and drops its other cached histories so they're fetched again when opened.
- The sender's own connection is always included in the fan-out. `$connect` only joins conversations that existed when the socket opened, so a brand-new conversation has no `Connections` rows yet.
- Connections that closed without a clean `$disconnect` are discovered lazily, when `postToConnection` returns `GoneException`, and cleaned up then. A connection recorded in the last 30 seconds is left alone, since one still in `$connect` answers the same way. Any other delivery error for one recipient is logged and skipped, so one bad connection never blocks the rest.
- The management API client is built from the event's domain and stage, and reused between invocations.

## Deployment

```mermaid
flowchart LR
    PR["Pull request"] --> CI["CI: typecheck, lint, unit tests,<br/>cdk synth, CodeQL"]
    CI --> Stg["Deploy the PR to staging<br/>(smoke + browser tests,<br/>then E2E data cleanup)"]
    Stg -->|green + merge| Main["main"]
    Main --> Prod["Deploy to prod<br/>(smoke tests)"]
```

- **Two stacks:** `ChatterStack` (prod) and `ChatterStack-staging`, from the same code and the same workflow (`deploy-stack.yml`). Every PR from this repo, apart from Dependabot's, deploys to the shared staging stack (so a dependency update first runs in prod); merging to `main` deploys prod only.
- **Docs:** a change to Markdown files only skips the staging deploy on its PR, and the prod deploy on merge. The other checks still run.
- **No URL coupling:** the client calls `/api` on its own origin and gets the WebSocket URL from `/api/auth/ws-ticket`, so the build doesn't depend on the backend's URLs.
- **Infra and client are decoupled:** CDK only provisions the bucket and distribution. The built client is synced by the workflow, not by CDK. The workflow also sets `Cache-Control`: hashed files under `/assets/` are `immutable` for a year, and everything else is `no-cache`.
- **Credentials:** GitHub Actions assumes an AWS role via OIDC, so no long-lived keys are stored (`AWS_DEPLOY_ROLE_ARN`). The JWT secret isn't in GitHub at all: it's an SSM SecureString per stage (`/chatter/<stage>/jwt-secret`), created by hand once before that stage's first deploy, or the functions fail on startup: `aws ssm put-parameter --region us-east-1 --type SecureString --name /chatter/<stage>/jwt-secret --value "$(openssl rand -base64 48)"` (a different value per stage, at least 32 characters; rotate with `--overwrite` and a redeploy, which logs everyone out).
- **Same-origin REST API:** the session is an httpOnly `SameSite=Strict; Secure` cookie, which browsers reject from a different site's response, so the REST API can't live on `*.execute-api.amazonaws.com` while the client is on another domain; CloudFront routes both under one origin instead.
- **WebSocket stays direct:** API Gateway answers 403 to an upgrade arriving via CloudFront, and it doesn't need to be proxied: the handshake authenticates with the ticket in its query string, and browsers apply neither cookies nor CORS to it. The ticket response carries the URL, so the client build needs no backend URL.
- **Domain records:** the prod stack also publishes SPF and DMARC records saying the domain sends no mail, and a CAA record allowing only Amazon to issue certificates for it and its subdomains (`lib/domain-records.ts`). The registration itself (Route 53 Domains) is managed by hand.
- **Security headers:** CloudFront adds HSTS, nosniff, frame options and a referrer policy to both the client and `/api/*`, plus a Content-Security-Policy on the client.

## Logs

Each Lambda logs to its own group, and the HTTP API writes one access log line per request (route, status, latency, and the Lambda request ID to find the matching function log). All of these expire after 30 days (`lib/logs.ts`). The access log holds no paths, query strings, IP addresses or user details. The WebSocket API has no access log: that needs the account-wide API Gateway CloudWatch role, which this stack doesn't manage.

## Metrics

Besides what AWS counts by itself, log lines are counted into `Chatter/<stage>` (`lib/metrics.ts`): `DeliveryFailures`, `SocketJoinFailures`, `ThrottledRequests`, `SuccessfulLogins`, `FailedLogins`, `Registrations` and `ColdStarts` (all functions together). The last four have no alarm. Both stages have them, which puts the account past CloudWatch's free 10 custom metrics and 10 alarms: up to about $1.50 a month.

## Dashboard

Each stage has a CloudWatch dashboard, `Chatter-<stage>` (`lib/dashboard.ts`), showing alarm status, logins, new accounts, REST traffic and latency, messages, and rate limits and cold starts, over the last 7 days by default.

## Staging access

With the `STAGING_ACCESS_KEY` GitHub secret set (at least 32 characters), staging is closed to everyone without it (`lib/staging-lock.ts`). The browser asks for a password (user `staging`, password the key), checked by a CloudFront function. The HTTP API's own URL is public, so CloudFront adds a secret header that an authorizer there requires. The WebSocket needs a ticket from that API. To change the key, update the secret and redeploy staging. Prod is never locked.

## Alarms

`lib/alarms.ts` raises an alarm on any of these within 5 minutes: a 5xx from the HTTP API, a `sendMessage`, `$connect` or `$disconnect` error, a throttled `sendMessage` or `$connect`, a message that was saved but couldn't be delivered live, or open sockets that couldn't join a new conversation (the last two counted from the functions' logs). Ten 429s in 5 minutes (throttled, a locked login, or a daily cap) also raise one. Prod also alarms on a sudden rush, to be looked into: 500 REST requests, or 2,000 WebSocket messages (counted in both directions), within 5 minutes. Those and the health check's alarm (below) are prod only. Alarms post to an SNS topic per stage, and email once when they go from OK to ALARM, not once per error.

A Lambda subscribed to the topic (`src/alarms/notifyDiscord.ts`) posts each alarm to a Discord webhook (prod's mention `@everyone`, so they notify). It reads the URL from the SSM SecureString `/chatter/<stage>/discord-webhook`, and does nothing if there isn't one, so only prod has it. The URL lets anyone post to the channel, so it's created by hand and never committed: `aws ssm put-parameter --region us-east-1 --type SecureString --name /chatter/prod/discord-webhook --value <url>`. No redeploy is needed after creating or changing it. If Discord is down the alarm is retried twice and then dropped; nothing watches this function itself.

Other subscribers, such as email, can be added by hand to the topic (the `AlarmTopicArn` stack output).

Those only see real requests, so prod also has a health check (`lib/health-check.ts`): every 5 minutes a Lambda requests the site and `/api/health`, trying each twice, and alarms if either keeps failing. It doesn't exercise login or messaging, and it runs in the app's region, so a region-wide outage could silence it.

## Cost profile

An AWS Budget on the whole account (declared by the prod stack, `lib/budget.ts`) posts to Discord when the month's spend passes $5 and $10. It only warns.

No real fixed costs: no NAT gateway, VPC, WAF, or Secrets Manager. The one standing charge is the Route 53 hosted zone for the custom domain (about $0.50 a month). At about 100 messages a day the bill is effectively $0; around 1,000 daily active users it's roughly $10–15/month, dominated by API Gateway and DynamoDB writes. These are estimates, not measurements.

## Shared limits

The HTTP API's throttles are for everyone together, so one client flooding it gets other users 429s too. Login and register have their own limits; the other routes appear to share the default one (15 a second, bursts of 30).

## Known gaps

Things that are deliberately unfinished or worth knowing before real users:

- **Logout doesn't revoke.** Tokens are valid for their 7 days wherever they were copied. Adding a per-user token version would fix it; we decided it isn't worth it yet (see the closed ticket #68).
- **Scaling limits.** The user list is a single partition of one index (every user shares one key), and each page of conversations makes one participants query per conversation. Both are fine at personal scale; see #69.
- **Limited monitoring.** Only the alarms above: nothing alerts on latency, and cost only through the budget.
- **No video signaling yet.** Roadmap step 8 (`call:*` WebSocket routes) is not built.
