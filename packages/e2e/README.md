# @chatter/e2e

Tests that run against a **real deployed environment** (never mocks, never `pnpm test`).

## Smoke tests

Read-only checks that a deploy is alive and wired together: health, auth rejects anonymous callers, CORS, the client's app shell, the WebSocket rejects bad tokens. Nothing here creates or changes data, so they are safe to run against prod.

```sh
API_URL=https://<id>.execute-api.us-east-1.amazonaws.com \
WS_URL=wss://<id>.execute-api.us-east-1.amazonaws.com/<stage> \
CLIENT_URL=https://<client domain> \
pnpm --filter @chatter/e2e run smoke
```

The three URLs are the `HttpApiUrl`, `WebSocketUrl` and `ClientUrl` outputs of the deployed stack. `deploy.yml` runs this after every deploy.
