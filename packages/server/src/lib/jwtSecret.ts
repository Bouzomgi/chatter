// The placeholder `cdk synth` uses when no real secret is configured, so CI
// can render the stack without secrets. It must never be what a deployed
// function signs tokens with, so both the CDK app and the Lambdas reject it.
export const UNSAFE_DEV_SECRET = 'unsafe-dev-secret-do-not-deploy-with-this-value'

export const MIN_SECRET_LENGTH = 32

// Throws (with a message that says what to do) unless `secret` is usable.
// Called where the secret is used, not just where it's configured, so a
// misconfigured deploy fails loudly instead of quietly signing tokens with a
// guessable key.
export function validateJwtSecret(secret: string | undefined): string {
  if (!secret) {
    throw new Error('JWT_SECRET is not set. Set it to a random string of at least 32 characters (see DEPLOY.md).')
  }
  if (secret === UNSAFE_DEV_SECRET) {
    throw new Error('JWT_SECRET is the unsafe development placeholder. Set a real secret (see DEPLOY.md).')
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET is too short (${secret.length} characters); it must be at least ${MIN_SECRET_LENGTH}.`)
  }
  return secret
}

// What the CDK app passes to the stack. A real deploy must supply a valid
// secret. The placeholder is only handed out when synth is explicitly allowed
// to use it (the `synth` scripts set CDK_ALLOW_UNSAFE_SECRET=1), so a plain
// `cdk deploy` with the variable forgotten fails here, at deploy time.
export function resolveJwtSecret(env: NodeJS.ProcessEnv): string {
  if (env.JWT_SECRET) return validateJwtSecret(env.JWT_SECRET)
  if (env.CDK_ALLOW_UNSAFE_SECRET === '1') return UNSAFE_DEV_SECRET
  return validateJwtSecret(undefined)
}
