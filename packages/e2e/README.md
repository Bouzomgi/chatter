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

`CLIENT_URL` is the stack's `ClientUrl` output, `API_URL` is that plus `/api` (CloudFront forwards it to the HTTP API), and `WS_URL` is the `WebSocketUrl` output (the WebSocket API is reached directly). The deploy workflow (`deploy-stack.yml`) runs this after every deploy, staging and prod.

## Browser E2E tests (Playwright)

`browser/` drives real Chromium sessions through the deployed client: two users (separate browser contexts) register, start a conversation, and message each other, covering login and its cookie, the REST API, the WebSocket and live delivery together. This is the layer that catches wiring bugs unit and smoke tests can't, such as the session cookie being rejected as cross-site.

These tests **write data**: they register throwaway users named `e2e-<label>-<id>@example.com`, unique per run, and never touch existing accounts. So they refuse to run unless `E2E_ALLOW_WRITES=true`, and the deploy workflow only runs them against non-prod stages (`staging`), whose tables are separate from prod's. After the run, the workflow removes those `e2e-*` users and their conversations and messages (`packages/server/bin/cleanup-e2e.ts`).

```sh
CLIENT_URL=https://staging.chitchatter.link \
E2E_ALLOW_WRITES=true \
pnpm --filter @chatter/e2e run browser
```

Tests run in parallel (3 workers, 1 in CI to stay under the API's rate limit); set `E2E_WORKERS=1` to run them one at a time, e.g. to read a single run in the logs.

First time locally: `pnpm --filter @chatter/e2e exec playwright install chromium`. On failure Playwright keeps screenshots in `test-results/` (uploaded as a workflow artifact in CI). Locally it keeps a trace too (open it with `pnpm exec playwright show-trace <trace.zip>`); CI records none, because traces hold passwords and session cookies.

Each test is described in [`BROWSER_TESTS.md`](./BROWSER_TESTS.md). Keep that file updated when tests change.

Where the stage is locked (see `ARCHITECTURE.md`), set `STAGING_ACCESS_KEY` too. The smoke tests also take `HTTP_API_URL` (the stack's `HttpApiUrl` output), to check the API refuses direct requests.
