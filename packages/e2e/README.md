# @chatter/e2e

Tests that run against a **real deployed environment** (never mocks, never `pnpm test`).

## Smoke tests

Read-only checks that a deploy is alive and wired together: health, auth rejects anonymous callers, the API is served from the client's own origin, the client's app shell, the WebSocket rejects bad tokens. Nothing here creates or changes data, so they are safe to run against prod.

```sh
CLIENT_URL=https://<client domain> \
API_URL=https://<client domain>/api \
WS_URL=wss://<client domain>/ws \
pnpm --filter @chatter/e2e run smoke
```

The API and WebSocket are served from the client's own origin (`/api`, `/ws`), so all three URLs share one host: the stack's `ClientUrl` output. `deploy.yml` runs this after every deploy.
