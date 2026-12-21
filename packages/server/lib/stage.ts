// Resolves which environment `cdk synth`/`cdk deploy` is building, from env
// vars. Pure (takes the env as an argument) so bin/app.ts stays logic-free
// and this can be unit tested.
//
//   STAGE unset / "prod"  -> the production stack, exactly as it always was
//   STAGE=<anything else> -> an isolated sibling stack, e.g. ChatterStack-staging

export interface StageConfig {
  stage: string
  stackId: string
  /** FQDN the client is served from; undefined = generated cloudfront.net URL. */
  domainName?: string
  /** Apex of the Route 53 zone to look up, when it differs from domainName. */
  zoneName?: string
  /** Explicit CORS origin override. Never applied to non-prod stages. */
  clientOrigin?: string
}

const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,19}$/

export function resolveStageConfig(env: Record<string, string | undefined>): StageConfig {
  // `|| undefined` throughout: an unset GitHub Actions variable arrives as '',
  // not as unset.
  const stage = env.STAGE || 'prod'
  const domainName = env.DOMAIN_NAME || undefined

  if (stage === 'prod') {
    return {
      stage,
      stackId: 'ChatterStack',
      domainName,
      clientOrigin: env.CLIENT_ORIGIN || undefined,
    }
  }

  // The stage becomes part of a stack id, a DNS label, and an API Gateway
  // stage name, so keep it to what's valid in all three.
  if (!STAGE_PATTERN.test(stage)) {
    throw new Error(`Invalid STAGE "${stage}": use lowercase letters, digits and hyphens (max 20, starting with a letter)`)
  }

  return {
    stage,
    stackId: `ChatterStack-${stage}`,
    // Serve the client from <stage>.<DOMAIN_NAME>, in the same hosted zone as
    // prod. With no DOMAIN_NAME (e.g. CI synth, which has no AWS credentials
    // for the zone lookup) it falls back to the generated CloudFront URL.
    domainName: domainName ? `${stage}.${domainName}` : undefined,
    zoneName: domainName,
    // CLIENT_ORIGIN is prod's override; applying it here would point a
    // non-prod API's CORS at the prod client.
    clientOrigin: undefined,
  }
}
