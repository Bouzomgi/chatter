export const MIN_SECRET_LENGTH = 32

// Throws (with a message that says what to do) unless `secret` is usable.
// Called where the secret is loaded, so a misconfigured deploy fails loudly
// instead of quietly signing tokens with a guessable key.
export function validateJwtSecret(secret: string | undefined): string {
  if (!secret) {
    throw new Error(
      'The JWT secret is not set. Create the SSM parameter (a random string of at least 32 characters; see ARCHITECTURE.md).',
    )
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `The JWT secret is too short (${secret.length} characters); it must be at least ${MIN_SECRET_LENGTH}.`,
    )
  }
  return secret
}
