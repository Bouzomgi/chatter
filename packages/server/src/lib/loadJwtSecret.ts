import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import { validateJwtSecret } from './jwtSecret.js'

async function readParameter(name: string): Promise<string | undefined> {
  const res = await new SSMClient({}).send(new GetParameterCommand({ Name: name, WithDecryption: true }))
  return res.Parameter?.Value
}

// Deployed functions read the SSM SecureString named by JWT_SECRET_PARAM at
// cold start (DEPLOY.md). JWT_SECRET is for local runs and tests; the param wins.
export async function loadJwtSecret(
  env: NodeJS.ProcessEnv,
  fetchParameter: (name: string) => Promise<string | undefined> = readParameter,
): Promise<string> {
  if (env.JWT_SECRET_PARAM) return validateJwtSecret(await fetchParameter(env.JWT_SECRET_PARAM))
  return validateJwtSecret(env.JWT_SECRET)
}
