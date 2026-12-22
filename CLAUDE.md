# Chatter (serverless)

A rebuild of [chatter-server](https://github.com/Bouzomgi/chatter-server)'s backend on API Gateway, Lambda, and DynamoDB — see that repo's `AUDIT.md`/design docs for why. `packages/client` and `packages/shared` are carried over as-is to start; `packages/server` is new.

## Development workflow

Same discipline as the original project: `main` is protected — every feature lands on its own branch, opens a PR, and **must pass CI before merging**. Nothing gets merged on faith; by the time a feature reaches `main`, CI has already proven it typechecks, lints, has passing tests, and (for infra changes) synthesizes cleanly.

1. Branch per feature/step (see roadmap below).
2. Push, open a PR.
3. CI runs CodeQL code scanning (`.github/workflows/codeql.yml`, required by the `main` ruleset) alongside `typecheck`, `lint`, `test`, and `pnpm --filter server run synth` (renders the CDK stack to CloudFormation locally — no AWS credentials needed, but it catches broken infra code before it ever reaches an account). For PRs from this repo it then deploys the PR to the shared staging stack and smoke-tests it (see `DEPLOY.md`).
4. Once AWS credentials are wired up (see `DEPLOY.md`), validate against the real deployed stack the same way the original project validated against its Docker Compose stack — don't skip that step once it's available.
5. Merge only after CI is green.

## Roadmap

Each step below is one branch/PR, in order:

1. ~~**Scaffold**~~ — workspace, CDK app with placeholder DynamoDB tables (`Users`, `Participants`, `Messages`, `Connections`) and a `/health` Lambda behind an HTTP API. CI wired up. *(done)*
2. ~~**Auth**~~ — `register`/`login` Lambdas, `Users` table, JWT issuing. *(done)*
3. ~~**WebSocket connect/disconnect**~~ — `$connect`/`$disconnect` Lambdas, `Connections` table. *(done)*
4. ~~**Send message**~~ — `sendMessage` Lambda: write to `Messages`, fan out via `postToConnection`. *(done)*
5. ~~**REST conversations/users routes**~~ — `getConversations`, `getMessages`, `createConversation`, `updateMe`, `markRead`. *(done)*
6. ~~**Client rewiring**~~ — native `WebSocket` in place of `socket.io-client`; `api.ts`/raw `fetch` calls go to `/api` on the client's own origin (CloudFront forwards to API Gateway). *(done)*
7. **Deploy pipeline** — `cdk deploy` on merge to `main`; static client build to S3 + CloudFront. See `DEPLOY.md` for the one-time AWS/OIDC setup this needs before it can run.
8. **Video chat signaling** *(stretch)* — `call:offer`/`call:answer`/`call:ice-candidate` WebSocket routes, same shape as `sendMessage`.

## Notes carried over from the original project

- `packages/shared` stays TypeScript-types-only, consumed via workspace protocol.
- `pnpm coverage` runs the client and server unit tests with a v8 coverage report (text summary, plus HTML in each package's git-ignored `coverage/`). CI's `unit` job runs it and fails below the floors set in each package's `vitest.config.ts` (roughly 85–90% statements/lines, 80–85% branches, 80% functions client / 90% server; see the configs for the exact numbers). They're a regression guard just under where we are, not a target to chase. Coverage shows which lines ran, not whether the assertions are meaningful.
- `FormField` renders no `<label>` — use `getByPlaceholder` in tests; `getByRole('button')` for the submit arrow.
- E2E tests (once reintroduced in a later step) must run against a real deployed environment and never create/delete data outside a dedicated test account.
