import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda'
import { issueToken, tokenCookie } from '../../lib/auth.js'
import { emailSchema } from '../../lib/credentials.js'
import { json, parseJsonBody } from '../../lib/http.js'
import { getUserByEmail, getUserByUsername, toPublicUser } from '../../lib/users.js'

const loginSchema = z.object({
  // An email or a username. Usernames can't contain "@" (see usernameSchema),
  // so its presence says which one this is. `email` is the old name for the
  // same field, still accepted.
  identifier: z.string().trim().min(1).optional(),
  email: z.string().trim().min(1).optional(),
  password: z.string().min(1),
})

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const parsed = loginSchema.safeParse(parseJsonBody(event.body))
  const identifier = parsed.success ? (parsed.data.identifier ?? parsed.data.email) : undefined
  if (!parsed.success || !identifier) {
    return json(400, { error: 'all fields required' })
  }

  let user
  if (identifier.includes('@')) {
    const email = emailSchema.safeParse(identifier)
    if (!email.success) return json(400, { error: email.error.issues[0].message })
    // Accounts made before emails were normalized may be stored with their
    // original casing; pass what was typed so they can still log in.
    user = await getUserByEmail(email.data, identifier)
  } else {
    user = await getUserByUsername(identifier)
  }

  // Same answer whether the account is missing or the password is wrong, so
  // login can't be used to find out which usernames or emails exist.
  if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) {
    return json(401, { error: 'Invalid credentials' })
  }

  return json(200, toPublicUser(user), [tokenCookie(issueToken(user.userId))])
}
