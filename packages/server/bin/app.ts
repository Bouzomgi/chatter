#!/usr/bin/env node
import { App } from 'aws-cdk-lib'
import { ChatterStack } from '../lib/chatter-stack.js'
import { resolveStageConfig } from '../lib/stage.js'

const app = new App()

// STAGE selects the environment (lib/stage.ts); one stack per run, so no stack-name arg.
const config = resolveStageConfig(process.env)

new ChatterStack(app, config.stackId, {
  stage: config.stage,
  // Pinned only with a custom domain (the zone lookup needs a concrete
  // account/region), so CI synth works without credentials.
  env: config.domainName
    ? { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION }
    : undefined,
  domainName: config.domainName,
  zoneName: config.zoneName,
  accessKey: process.env.STAGING_ACCESS_KEY || undefined,
})
