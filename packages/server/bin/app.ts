#!/usr/bin/env node
import { App } from 'aws-cdk-lib'
import { ChatterStack } from '../lib/chatter-stack.js'
import { resolveStageConfig } from '../lib/stage.js'
import { resolveJwtSecret } from '../src/lib/jwtSecret.js'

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
  // A real deploy must pass a real secret, e.g. `JWT_SECRET=... cdk deploy`;
  // without one this throws. `cdk synth` in CI has no secret, so the `synth`
  // scripts set CDK_ALLOW_UNSAFE_SECRET=1 to get a clearly-fake placeholder
  // that the Lambdas themselves refuse to run with. See src/lib/jwtSecret.ts.
  jwtSecret: resolveJwtSecret(process.env),
})
