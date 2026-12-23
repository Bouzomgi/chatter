# Chatter

A personal chat app modeled on iMessage, built serverless: a static React client on S3 + CloudFront, a REST API and a WebSocket API on API Gateway, Lambda for compute, and DynamoDB for storage. Everything is pay-per-use and defined as one AWS CDK stack. It is a rebuild of the backend of [chatter-server](https://github.com/Bouzomgi/chatter-server), which ran on Express, Socket.io and Postgres.

## Packages

| Package | What it is |
|---|---|
| `packages/client` | React + TypeScript + Vite frontend |
| `packages/server` | AWS CDK app (`lib/chatter-stack.ts`) and the Lambda handlers (`src/http`, `src/ws`, `src/lib`) |
| `packages/shared` | TypeScript types shared by client and server |
| `packages/e2e` | Smoke and browser (Playwright) tests that run against a deployed environment |

## Getting started

Needs Node 24 (see `.nvmrc`) and pnpm 9.

```sh
pnpm install
```

There is no local backend: the API is Lambda behind API Gateway, and the client talks to it through its own origin, so a login cookie only works against a deployed stack. In practice you work against the unit tests and the staging stack that every PR deploys to (see [DEPLOY.md](DEPLOY.md)). `pnpm --filter @chatter/client run dev` starts the Vite dev server for UI work, but it has no API to call unless you point `VITE_API_URL` at a deployed one, and that will not hold a login session.

## Checks

Run from the repo root; each runs in every package.

```sh
pnpm typecheck    # tsc --noEmit
pnpm lint         # eslint, no warnings allowed
pnpm test         # unit tests (Vitest)
pnpm coverage     # unit tests with coverage; fails below the floors in each vitest.config.ts
pnpm --filter @chatter/server run synth   # render the CDK stack to CloudFormation (no AWS credentials needed)
```

CI runs the same checks on every PR, then deploys the PR to the staging stack and runs the smoke and browser tests against it.

## Deploying

Merging to `main` deploys to production automatically. The one-time AWS and GitHub setup (CDK bootstrap, OIDC role, secrets, custom domain) and what the pipeline does are in [DEPLOY.md](DEPLOY.md).

## More docs

- [ARCHITECTURE.md](ARCHITECTURE.md): how the pieces fit, routes, auth, data model, realtime message flow and known gaps
- [DEPLOY.md](DEPLOY.md): AWS setup, staging, and the pipeline
- [packages/e2e/README.md](packages/e2e/README.md): running the smoke and browser tests; [BROWSER_TESTS.md](packages/e2e/BROWSER_TESTS.md) lists what each browser test covers
- [CLAUDE.md](CLAUDE.md): development workflow and roadmap
