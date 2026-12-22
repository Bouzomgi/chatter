import { z } from 'zod'

// Emails are case-insensitive in practice, and people paste them with stray
// spaces. Every place that stores or looks up an email goes through this, so
// `Bob@x.com ` and `bob@x.com` are the same account.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export const emailSchema = z
  .string()
  .transform(normalizeEmail)
  .pipe(z.string().max(254, 'email is too long').email('enter a valid email'))

export const USERNAME_MIN = 3
export const USERNAME_MAX = 32
export const PASSWORD_MIN = 8
// bcrypt only reads the first 72 bytes, so anything longer is silently ignored.
// Reject it rather than let two different passwords look the same.
export const PASSWORD_MAX_BYTES = 72

// Shown to other users and used as a DynamoDB key, so keep it to plain
// characters (no spaces, no markup, no lookalike unicode).
export const usernameSchema = z
  .string()
  .trim()
  .min(USERNAME_MIN, `username must be at least ${USERNAME_MIN} characters`)
  .max(USERNAME_MAX, `username must be at most ${USERNAME_MAX} characters`)
  .regex(/^[A-Za-z0-9_.-]+$/, 'username can only use letters, numbers, ".", "_" and "-"')

export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN, `password must be at least ${PASSWORD_MIN} characters`)
  .refine((p) => Buffer.byteLength(p, 'utf8') <= PASSWORD_MAX_BYTES, {
    message: `password must be at most ${PASSWORD_MAX_BYTES} bytes`,
  })
