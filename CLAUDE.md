# Chatter (serverless)

A rebuild of [chatter-server](https://github.com/Bouzomgi/chatter-server)'s backend on API Gateway, Lambda, and DynamoDB — see that repo's `AUDIT.md`/design docs for why. `ARCHITECTURE.md` describes how it fits together.

## Development workflow

`main` is protected — every feature lands on its own branch, opens a PR, and **must pass CI before merging**.

1. Branch per feature/step (see roadmap below).
2. Push, open a PR.
3. CI runs CodeQL code scanning (`.github/workflows/codeql.yml`, required by the `main` ruleset) alongside `typecheck`, `lint`, `test`, and `pnpm --filter server run synth` (renders the CDK stack locally, no AWS credentials needed, to catch broken infra code). For PRs from this repo it then deploys the PR to the shared staging stack and smoke-tests it. A PR that only changes Markdown skips the staging deploy, and merging it doesn't deploy.
4. Merge only after CI is green, including the staging deploy and its smoke and browser tests. Merging to `main` deploys to prod.

Every PR description links to staging (`https://staging.chitchatter.link`) and has a Cost section; `.github/pull_request_template.md` has both. Staging is shared, so say to check the commit label in the header matches the PR before testing. Staging asks for a password (user `staging`, the access key); never put the key in a PR, commit or log.

Before opening a PR, review the comments and docs the change touches and update them in the same PR. A new feature or behavior change usually means checking:

- comments next to the code you changed or that depends on it, which go stale quietly. Fix or delete them; don't leave one that's no longer true;
- `ARCHITECTURE.md` (routes, data model, auth, deployment, known gaps), `packages/e2e/README.md` and `packages/e2e/BROWSER_TESTS.md`, and this file's roadmap;
- the PR's own new comments: keep only the ones that explain a non-obvious *why*, not what the code does or how it used to work.

## Roadmap

Each step below is one branch/PR, in order:

1. ~~**Scaffold**~~ — workspace, CDK app with placeholder DynamoDB tables (`Users`, `Participants`, `Messages`, `Connections`) and a `/health` Lambda behind an HTTP API. CI wired up. *(done)*
2. ~~**Auth**~~ — `register`/`login` Lambdas, `Users` table, JWT issuing. *(done)*
3. ~~**WebSocket connect/disconnect**~~ — `$connect`/`$disconnect` Lambdas, `Connections` table. *(done)*
4. ~~**Send message**~~ — `sendMessage` Lambda: write to `Messages`, fan out via `postToConnection`. *(done)*
5. ~~**REST conversations/users routes**~~ — `getConversations`, `getMessages`, `createConversation`, `updateMe`, `markRead`. *(done)*
6. ~~**Client rewiring**~~ — native `WebSocket` in place of `socket.io-client`; `api.ts`/raw `fetch` calls go to `/api` on the client's own origin (CloudFront forwards to API Gateway). *(done)*
7. ~~**Deploy pipeline**~~ — every PR deploys to a shared staging stack and is smoke- and browser-tested there; merging to `main` deploys prod. *(done)*
8. **Video chat signaling** *(stretch)* — `call:offer`/`call:answer`/`call:ice-candidate` WebSocket routes, same shape as `sendMessage`.

## Notes

- Error messages shown to users are lowercase with no periods (an ellipsis is fine).
- `packages/shared` stays TypeScript-types-only, consumed via workspace protocol.
- `pnpm coverage` runs the client and server unit tests with a v8 coverage report (text summary, plus HTML in each package's git-ignored `coverage/`). CI's `unit` job fails below the floors in each package's `vitest.config.ts` (roughly 85–90% statements/lines, 80–85% branches, 80% functions client / 90% server). They're a regression guard just under where we are, not a target. Coverage shows which lines ran, not whether the assertions are meaningful.
- Code formatting is Prettier (`.prettierrc`: no semicolons, single quotes, trailing commas only in objects and arrays, 120 columns). `pnpm format` fixes it and CI's `static` job fails on `pnpm format:check`. Prettier only covers code under `packages/`, not the markdown docs.
- `FormField`'s `<label>` is visually hidden — use `getByPlaceholder` in tests; `getByRole('button')` for the submit arrow.
- E2E tests (`packages/e2e`) run against a real deployed environment, and the browser ones only against non-prod. They create `e2e-*` users that the staging deploy cleans up afterwards; they never touch other accounts.
