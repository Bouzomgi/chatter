# @chatter/e2e

Tests that run against a **real deployed environment** (never mocks, never `pnpm test`).

## Smoke tests

Read-only checks that a deploy is alive and wired together: health, auth rejects anonymous callers, the REST API is served from the client's own origin, the client's app shell, the WebSocket rejects bad tokens. Nothing here creates or changes data, so they are safe to run against prod.

```sh
CLIENT_URL=https://<client domain> \
API_URL=https://<client domain>/api \
WS_URL=wss://<id>.execute-api.us-east-1.amazonaws.com/<stage> \
pnpm --filter @chatter/e2e run smoke
```

`CLIENT_URL` is the stack's `ClientUrl` output, `API_URL` is that plus `/api` (CloudFront forwards it to the HTTP API), and `WS_URL` is the `WebSocketUrl` output (the WebSocket API is reached directly). `deploy.yml` runs this after every deploy.
