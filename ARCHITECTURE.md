# Architecture

Chatter is a serverless chat app: a static React client, a REST API, and a WebSocket API, all backed by DynamoDB. There are no servers, VPCs, or containers; everything is pay-per-use. Infrastructure is a single CDK stack (`packages/server/lib/chatter-stack.ts`).

For workflow and roadmap see `CLAUDE.md`; for one-time AWS setup see `DEPLOY.md`.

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
        WS["WebSocket API<br/>stage: prod"]
    end

    subgraph Compute["Lambda (Node 24)"]
        RestFns["REST handlers<br/>auth, users, conversations"]
        WsFns["WS handlers<br/>onConnect, onDisconnect, sendMessage"]
    end

    DDB[("DynamoDB<br/>9 on-demand tables")]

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
| Realtime | API Gateway WebSocket API | Routes: `$connect`, `$disconnect`, `sendMessage`. Single stage `prod`, auto-deploy. |
| Compute | Lambda, Node 24, 128 MB default | 10 s timeout on everything except `/health`. Not in a VPC. |
| Storage | DynamoDB, on-demand | Removal policy `DESTROY` for now (see Known gaps). |

## Packages

| Package | Role |
|---|---|
| `packages/client` | React + Vite SPA. Calls `/api` (REST) on its own origin and opens a native `WebSocket` to the URL that `/api/auth/ws-ticket` returns. |
| `packages/shared` | TypeScript types only, consumed via workspace protocol. |
| `packages/server` | CDK app (`lib/chatter-stack.ts`) and Lambda source: `src/http/*` (REST), `src/ws/*` (WebSocket), `src/lib/*` (DynamoDB access and auth helpers). |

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
| GET | `/users` | `getUsers` | cookie |
| PUT | `/users/me` | `updateMe` | cookie |
| GET | `/conversations` | `getConversations` | cookie |
| POST | `/conversations` | `createConversation` | cookie |
| GET | `/conversations/{id}/messages` | `getMessages` | cookie |
| PATCH | `/conversations/{id}/read` | `markRead` | cookie |

**WebSocket API**

| Route | Handler | Purpose |
|---|---|---|
| `$connect` | `onConnect` | Verify ticket, register the connection, join the user's conversations |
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
    H->>D: look up user by email, verify password
    H-->>C: Set-Cookie: token=JWT (httpOnly, 7d)

    Note over C,W: Opening a socket
    C->>H: GET /auth/ws-ticket (cookie)
    H-->>C: { token: JWT, 60s expiry }
    C->>W: wss://...?token=<ticket>
    W->>W: onConnect verifies ticket
    W->>D: store connectionId → userId, join conversations
```

- **Session:** a 7-day JWT in an httpOnly cookie, verified by `withAuth` on every protected REST route.
- **WebSocket ticket:** a 60-second JWT fetched immediately before connecting and passed as a query param. It's short-lived because URLs end up in logs and history.
- **Per-message auth:** after `$connect`, the socket has no token. `sendMessage` identifies the sender by looking up `connectionId` in `ConnectionUsers`.
- Both JWTs are signed with the same secret, kept in an SSM SecureString per stage (`/chatter/<stage>/jwt-secret`). Lambdas get only the parameter's name and read the value once at cold start (top-level await, so the functions are bundled as ES modules); it never appears in the CloudFormation template or function config.

## Data model

Nine tables (plus one GSI), all on-demand. DynamoDB has no unique constraints beyond the primary key, so several tables exist purely to enforce uniqueness or provide a reverse lookup.

| Table | Key | Purpose |
|---|---|---|
| `Users` | `userId` | User records |
| `UsersByEmail` | `email` | Uniqueness guard. Written in the same transaction as `Users`. |
| `UsersByUsername` | `username` | Uniqueness guard and login lookup (login is by username). |
| `Conversations` | `conversationId` | Conversation metadata |
| `ConversationsByKey` | `participantSetKey` | Uniqueness guard: "does a conversation with exactly this set of people already exist?" |
| `Participants` | `conversationId` + `userId` | Membership and unread state. GSI `ByUserIndex` (`userId` + `conversationId`, keys only) answers "which conversations is this user in?" |
| `Messages` | `conversationId` + `sortKey` (`createdAt#messageId`) | Message history, naturally time-ordered per conversation |
| `Connections` | `conversationId` + `connectionId` | Who is listening to a conversation right now. This is the room-membership table for fan-out. |
| `ConnectionUsers` | `connectionId` | Reverse lookup. `$disconnect` and `sendMessage` only receive a `connectionId` and need to get back to a user. |

## Realtime message flow

This replaces Socket.io's `io.to(room).emit()`, which is one call in the original server but a query plus a loop here.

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
    par
        L->>D: Participants: mark unread for everyone else
    and
        L->>D: Connections: query listeners for conversation
        L->>W: postToConnection (each listener + sender)
        W-->>A: message:new
        W-->>B: message:new
    end
    Note over L,D: A 410 (stale connection) deletes that<br/>connection from Connections and ConnectionUsers
```

Details worth knowing:

- Input is validated with zod: `body` is 1–4000 characters after trimming.
- The sender's own connection is always included in the fan-out. `$connect` only joins conversations that existed when the socket opened, so a brand-new conversation has no `Connections` rows yet.
- Connections that closed without a clean `$disconnect` are discovered lazily, when `postToConnection` returns `GoneException`, and cleaned up then.
- The management API client is built per invocation because the domain and stage are only known from the event.

## Deployment

```mermaid
flowchart LR
    PR["Pull request"] --> CI["CI: typecheck, lint,<br/>test, cdk synth"]
    CI -->|green + merge| Main["main"]
    Main --> Deploy["Deploy workflow"]
    Deploy --> CDK["cdk deploy<br/>(OIDC role, no stored keys)"]
    CDK --> Out["Read stack outputs"]
    Out --> Build["Build client"]
    Build --> Sync["s3 sync --delete"]
    Sync --> Inv["CloudFront invalidation"]
```

- **No URL coupling:** the client calls `/api` on its own origin and gets the WebSocket URL from `/api/auth/ws-ticket`, so the build doesn't depend on the backend's URLs.
- **Infra and client are decoupled:** CDK only provisions the bucket and distribution. The built client is synced by the workflow, not by CDK.
- **Credentials:** GitHub Actions assumes an AWS role via OIDC, so no long-lived keys are stored (`AWS_DEPLOY_ROLE_ARN`).
- **Same-origin REST API:** the session is an httpOnly `SameSite=Strict; Secure` cookie. Browsers reject such a cookie from a different site's response, so the REST API can't live on `*.execute-api.amazonaws.com` while the client is on another domain; CloudFront routes both under one origin instead.
- **WebSocket stays direct:** API Gateway answers 403 to an upgrade arriving via CloudFront, and it doesn't need to be proxied: the handshake authenticates with the one-time ticket in its query string, and browsers apply neither cookies nor CORS to it. The ticket response carries the URL, so the client build needs no backend URL.

## Cost profile

No fixed costs: no NAT gateway, VPC, WAF, Route 53, or Secrets Manager. At about 100 messages a day the bill is effectively $0; around 1,000 daily active users it's roughly $10–15/month, dominated by API Gateway and DynamoDB writes. These are estimates, not measurements.

## Known gaps

Things that are deliberately unfinished or worth verifying before real users:

- **Cross-site cookie (verify first).** The session cookie is `SameSite=Strict`, but the client (`*.cloudfront.net`) and the API (`*.execute-api.amazonaws.com`) are different sites. Browsers don't send Strict cookies on cross-site requests, so authenticated REST calls may fail on the deployed stack even though they work locally. Likely fixes: serve the API under the same site (CloudFront behavior or a shared custom domain), or relax to `SameSite=None; Secure`.
- **`Secure` flag.** The cookie only adds `Secure` when `NODE_ENV === 'production'`, and the Lambdas don't set it.
- **No throttling.** Neither API has rate limits or WAF, and every request is billed.
- **Data protection.** Tables use `RemovalPolicy.DESTROY` with no point-in-time recovery. Switch to `RETAIN` and enable PITR before storing anything real.
- **Log retention.** Lambda log groups keep logs indefinitely.
- **JWT secret** is a plain Lambda environment variable, not Secrets Manager or SSM.
- **No video signaling yet.** Roadmap step 8 (`call:*` WebSocket routes) is not built.
