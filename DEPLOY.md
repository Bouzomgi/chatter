# Deploying Chatter

One-time AWS setup for `.github/workflows/deploy.yml`, which runs on every push to `main`. None of this is automated — it's account-level setup that has to happen before the pipeline can run at all.

## 1. Bootstrap CDK (once per AWS account/region)

From your own machine, with AWS credentials configured locally:

```sh
cd packages/server
pnpm exec cdk bootstrap aws://<ACCOUNT_ID>/<REGION>
```

This provisions the S3 bucket/IAM roles CDK itself needs to deploy anything — a one-time step, unrelated to this app specifically.

## 2. Let GitHub Actions assume a role via OIDC

No long-lived AWS access keys stored as GitHub secrets — the workflow assumes a role via OIDC instead.

1. In IAM → Identity providers, add `token.actions.githubusercontent.com` as an OIDC provider (skip if your account already has one — it's account-wide, not per-repo).
2. Create a role (e.g. `chatter-deploy`) trusting that provider, scoped to this repo and branch:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": { "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com" },
       "Action": "sts:AssumeRoleWithWebIdentity",
       "Condition": {
         "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
         "StringLike": { "token.actions.githubusercontent.com:sub": "repo:Bouzomgi/chatter:ref:refs/heads/main" }
       }
     }]
   }
   ```
3. Attach permissions the deploy needs — CloudFormation, Lambda, DynamoDB, API Gateway (v2), S3, CloudFront, IAM (CDK creates Lambda execution roles), and CloudWatch Logs. `AdministratorAccess` is the pragmatic starting point for a personal project; worth scoping down later, not blocking on it now.
   The policy this repo's deploy actually uses (an inline policy on the role; replace the placeholders). The DynamoDB statements are only for the staging E2E cleanup (`packages/server/bin/cleanup-e2e.ts`) and are limited to the staging tables, so the role can't touch prod data. The distribution IDs change if a distribution is ever replaced, so update them then. If a CDK deploy ever fails with an access-denied on a `cdk-hnb659fds-*` role, add that role here (e.g. `image-publishing` if you add Docker assets).

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "AssumeCdkRoles",
         "Effect": "Allow",
         "Action": "sts:AssumeRole",
         "Resource": [
           "arn:aws:iam::<ACCOUNT_ID>:role/cdk-hnb659fds-deploy-role-<ACCOUNT_ID>-<REGION>",
           "arn:aws:iam::<ACCOUNT_ID>:role/cdk-hnb659fds-file-publishing-role-<ACCOUNT_ID>-<REGION>",
           "arn:aws:iam::<ACCOUNT_ID>:role/cdk-hnb659fds-lookup-role-<ACCOUNT_ID>-<REGION>"
         ]
       },
       {
         "Sid": "ListClientBuckets",
         "Effect": "Allow",
         "Action": "s3:ListBucket",
         "Resource": [
           "arn:aws:s3:::chatterstack-clientbucket*",
           "arn:aws:s3:::chatterstack-staging-clientbucket*"
         ]
       },
       {
         "Sid": "SyncClientFiles",
         "Effect": "Allow",
         "Action": [
           "s3:GetObject",
           "s3:PutObject",
           "s3:DeleteObject"
         ],
         "Resource": [
           "arn:aws:s3:::chatterstack-clientbucket*/*",
           "arn:aws:s3:::chatterstack-staging-clientbucket*/*"
         ]
       },
       {
         "Sid": "InvalidateClientCaches",
         "Effect": "Allow",
         "Action": "cloudfront:CreateInvalidation",
         "Resource": [
           "arn:aws:cloudfront::<ACCOUNT_ID>:distribution/<PROD_DISTRIBUTION_ID>",
           "arn:aws:cloudfront::<ACCOUNT_ID>:distribution/<STAGING_DISTRIBUTION_ID>"
         ]
       },
       {
         "Sid": "StagingE2ECleanupUsers",
         "Effect": "Allow",
         "Action": [
           "dynamodb:Scan",
           "dynamodb:DeleteItem"
         ],
         "Resource": "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-UsersTable*"
       },
       {
         "Sid": "StagingE2ECleanupLookups",
         "Effect": "Allow",
         "Action": "dynamodb:DeleteItem",
         "Resource": [
           "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-UsersByEmailTable*",
           "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-UsersByUsernameTable*",
           "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-ConversationsTable*",
           "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-ConversationsByKeyTable*"
         ]
       },
       {
         "Sid": "StagingE2ECleanupConversationData",
         "Effect": "Allow",
         "Action": [
           "dynamodb:Query",
           "dynamodb:BatchWriteItem"
         ],
         "Resource": [
           "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-ParticipantsTable*",
           "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-MessagesTable*"
         ]
       },
       {
         "Sid": "StagingE2ECleanupParticipantsIndex",
         "Effect": "Allow",
         "Action": "dynamodb:Query",
         "Resource": "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/ChatterStack-staging-ParticipantsTable*/index/ByUserIndex"
       }
     ]
   }
   ```

## 3. Configure the repo

**Secrets** (Settings → Secrets and variables → Actions → Secrets):
- `AWS_DEPLOY_ROLE_ARN` — the role's ARN from step 2
- `JWT_SECRET` — a real secret, e.g. `openssl rand -base64 32`. **Must** be at least 32 characters (`cdk deploy` refuses a missing, short or placeholder secret, and the Lambdas throw on first use if one ever got through; `pnpm run synth` alone is allowed a placeholder, since it never deploys).
- `STAGING_JWT_SECRET` — the same kind of secret for the staging stack. **Use a different value from `JWT_SECRET`**, so a token from one environment is never valid in the other. Also at least 32 characters; the deploy workflow fails early if either is missing or too short.
- `STAGING_LOGIN_PASSWORD` *(optional)* — password for a standing staging account, so you can log in by hand without registering: username `demo` (registered with `demo@example.com`; login is by username only). Every staging deploy registers it if it's missing (8–72 bytes; it never touches an existing one, so changing the secret later won't change the password; change it in the app, or delete the user and redeploy). Never used for prod.

**Variables** (same page, Variables tab):
- `AWS_REGION` — e.g. `us-east-1`. Must be `us-east-1` if you use a custom domain.
- `DOMAIN_NAME` — optional, e.g. `chitchatter.link`. See "Custom domain" below.

## 4. First deploy

Push to `main` (or run the workflow manually). Nothing else is needed: the stack serves the client and the API from one CloudFront domain, so there's no origin to configure.

The REST API is served from that same origin (`/api`; CloudFront forwards it to API Gateway), which is what lets the `SameSite=Strict` session cookie work. There is no CORS configuration and no `CLIENT_ORIGIN`. The WebSocket API is reached directly: `/api/auth/ws-ticket` returns its URL along with the one-time ticket.

## Custom domain (optional)

Set the `DOMAIN_NAME` repo variable (e.g. `chitchatter.link`) to serve the client from your own domain instead of `*.cloudfront.net`. Requirements:

- The domain is the **apex of a Route 53 hosted zone in the same AWS account** (the stack looks the zone up by name).
- `AWS_REGION` is `us-east-1` — CloudFront only accepts ACM certificates issued there, and the stack throws otherwise.

The stack then issues a DNS-validated certificate (validation records are added to the zone automatically), attaches it to the distribution, and creates `A`/`AAAA` alias records.

The first deploy waits on certificate validation, usually a few minutes. Pointing the apex at CloudFront replaces any existing record for that name, so take down or migrate whatever currently serves the domain first.

## Staging

A second, isolated copy of the stack for testing against real AWS before (and apart from) prod. It's the same CDK code, selected with the `STAGE` env var:

| | prod (default) | staging |
|---|---|---|
| Stack id | `ChatterStack` | `ChatterStack-staging` |
| Client URL | `https://<DOMAIN_NAME>` | `https://staging.<DOMAIN_NAME>` |
| API / WebSocket | generated `execute-api` URLs | generated `execute-api` URLs (own APIs, own tables) |
| WebSocket stage name | `prod` | `staging` |
| Tags | none | `stage=staging` on every resource |

Staging lives in the same Route 53 zone as prod: with `DOMAIN_NAME=chitchatter.link` it gets its own ACM certificate and `staging.chitchatter.link` alias records. Nothing under the apex is touched. Its API is served from its own client origin, like prod's. The stage name is lowercase letters/digits/hyphens (max 20).

```sh
cd packages/server
STAGE=staging DOMAIN_NAME=chitchatter.link JWT_SECRET=<a different secret than prod> pnpm exec cdk deploy
```

With no `DOMAIN_NAME` (as in CI synth, which has no AWS credentials) staging falls back to generated `cloudfront.net` URLs. `pnpm --filter server run synth:staging` synthesizes it.

Use a different `JWT_SECRET` from prod, so a staging token is never valid in prod. Tear it down with `STAGE=staging DOMAIN_NAME=chitchatter.link pnpm exec cdk destroy`.

## What the pipeline actually does

Both workflows call one reusable workflow, `.github/workflows/deploy-stack.yml`, which deploys a single environment end to end: `cdk deploy` first (backend + the S3 bucket/CloudFront distribution, empty), then builds the client (it calls `/api` on its own origin and learns the WebSocket URL from `/api/auth/ws-ticket`, so nothing from the deploy is baked in), syncs the build to S3, invalidates the CloudFront cache, and finally runs the smoke tests (`packages/e2e`) against the freshly deployed URLs. The smoke tests are read-only, so they're safe on prod.

- **Pull requests** (`pr.yml`): after `test` passes, the `staging` job deploys the PR to the shared staging stack and smoke-tests it, so infra and client changes are proven against real AWS before they merge. It's skipped for fork and Dependabot PRs, which don't get repo secrets.
- **Merge to `main`** (`deploy.yml`): deploys straight to `prod`, with no second staging deploy: the PR already ran the same code through staging, and the `main` ruleset requires branches to be up to date, so what merges is what was tested. Prod's read-only smoke test runs after the deploy; a smoke failure fails the run but can't roll the deploy back. Staging keeps whatever the last PR deployed until the next PR runs.
- **One deploy per environment at a time.** Runs queue on a `deploy-<stage>` concurrency group. GitHub keeps only one waiting run per group, so if several PRs deploy at once, the older waiting runs are cancelled in favor of the newest. Re-run a cancelled one if you need it. Prod has its own group, so a merge-to-`main` deploy never waits behind a PR's staging deploy. If two merges land close together, the older queued prod run is cancelled in favour of the newer one, which contains it.
- **Staging is shared, not per-PR.** It always holds whichever deploy ran last.

### Make staging a required check

Branch protection only gates on checks you mark as required. If `test` is the only one, auto-merge can fire as soon as `test` passes, while the staging deploy is still running or has failed. After the `staging` job has run once, add its check (named like `staging / deploy`) under Settings → Branches (or Rulesets) → Require status checks.

### Prod data: backups and cleanup

In `prod` (and only there) the tables holding users, conversations and messages are **retained** and have **point-in-time recovery** (PITR) on. The short-lived connection tables, and every table in other stages, are not.

- **Restore:** PITR restores to any second in the last 35 days, but into a **new** table (DynamoDB Console, or `aws dynamodb restore-table-to-point-in-time`). Nothing is rewired automatically: to switch the app over, you'd point the stack at the restored table (or copy items back). Practise it once before you need it.
- **Deleting the prod stack no longer deletes the data.** The retained tables stay (and keep costing storage) until you delete them yourself.
- **Replacing a table** (e.g. changing its key) now leaves the old one behind, with its data, instead of destroying it. Migrate the data deliberately.

### Security note

The deploy role's trust policy accepts any ref from this repository, so any PR branch in the repo (including a PR that edits the workflows) can assume it and deploy code to this AWS account. Only people who can push branches to the repo can do this, and fork PRs are skipped. That's reasonable for a personal repo; tighten the role's `sub` condition (or use GitHub Environments with required reviewers) if more people get write access.
