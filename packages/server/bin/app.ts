#!/usr/bin/env node
import { App } from 'aws-cdk-lib'
import { ChatterStack } from '../lib/chatter-stack.js'
import { resolveStageConfig } from '../lib/stage.js'

const app = new App()

// STAGE selects the environment (default prod); see lib/stage.ts. One stack
// is created per run, so `cdk deploy` / `cdk synth` need no stack-name arg.
const config = resolveStageConfig(process.env)

new ChatterStack(app, config.stackId, {
  stage: config.stage,
  // Only pinned when a custom domain is in play — the hosted-zone lookup
  // needs a concrete account/region. Left env-agnostic otherwise so CI synth
  // works with no AWS credentials.
  env: config.domainName
    ? { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION }
    : undefined,
  domainName: config.domainName,
  zoneName: config.zoneName,
  // Falls back to a clearly-fake value so `cdk synth`/`cdk diff` work in CI
  // with no secrets configured. A real `cdk deploy` must pass the real
  // secret, e.g. via `JWT_SECRET=... cdk deploy`.
  jwtSecret: process.env.JWT_SECRET ?? 'unsafe-dev-secret-do-not-deploy-with-this-value',
  // Optional override — when unset, the stack derives it (custom domain, else
  // its own CloudFront domain), so a from-scratch deploy needs no bootstrap.
  clientOrigin: config.clientOrigin,
})
