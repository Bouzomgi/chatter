// Resolves which environment `cdk synth`/`cdk deploy` is building. Pure, so it
// can be unit tested.
//
//   STAGE unset / "prod"  -> the production stack
//   STAGE=<anything else> -> an isolated sibling stack, e.g. ChatterStack-staging

export interface StageConfig {
  stage: string
  stackId: string
  /** FQDN the client is served from; undefined = generated cloudfront.net URL. */
  domainName?: string
  /** Apex of the Route 53 zone to look up, when it differs from domainName. */
  zoneName?: string
}

const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,19}$/

export function resolveStageConfig(env: Record<string, string | undefined>): StageConfig {
  // `|| undefined`: an unset GitHub Actions variable arrives as ''.
  const stage = env.STAGE || 'prod'
  const domainName = env.DOMAIN_NAME || undefined

  if (stage === 'prod') {
    return {
      stage,
      stackId: 'ChatterStack',
      domainName,
    }
  }

  // The stage is part of a stack id, DNS label and API Gateway stage name.
  if (!STAGE_PATTERN.test(stage)) {
    throw new Error(`Invalid STAGE "${stage}": use lowercase letters, digits and hyphens (max 20, starting with a letter)`)
  }

  return {
    stage,
    stackId: `ChatterStack-${stage}`,
    // Served from <stage>.<DOMAIN_NAME> in prod's zone. Without DOMAIN_NAME (CI
    // synth has no credentials for the zone lookup) it uses the CloudFront URL.
    domainName: domainName ? `${stage}.${domainName}` : undefined,
    zoneName: domainName,
  }
}
