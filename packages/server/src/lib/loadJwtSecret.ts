import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import { validateJwtSecret } from './jwtSecret.js'

async function readParameter(name: string): Promise<string | undefined> {
  const res = await new SSMClient({}).send(new GetParameterCommand({ Name: name, WithDecryption: true }))
  return res.Parameter?.Value
}

// Where the JWT secret comes from. Deployed functions get JWT_SECRET_PARAM
// (the *name* of an SSM SecureString, set once per stage by hand; see
// DEPLOY.md) and read the value at cold start, so the secret is never in the
// CloudFormation template or the Lambda's configuration. JWT_SECRET is only
// for local runs and tests; the param wins if both are set.
export async function loadJwtSecret(
  env: NodeJS.ProcessEnv,
  fetchParameter: (name: string) => Promise<string | undefined> = readParameter,
): Promise<string> {
  if (env.JWT_SECRET_PARAM) return validateJwtSecret(await fetchParameter(env.JWT_SECRET_PARAM))
  return validateJwtSecret(env.JWT_SECRET)
}
