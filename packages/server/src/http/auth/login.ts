import bcrypt from 'bcryptjs'
import * as z from 'zod'
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda'
import { issueToken, tokenCookie } from '../../lib/auth.js'
import { isJsonRequest, json, notJson, parseJsonBody } from '../../lib/http.js'
import { clearLoginAttempts, recordLoginAttempt } from '../../lib/loginAttempts.js'
import { getUserByUsername, toPublicUser } from '../../lib/users.js'

const loginSchema = z.object({
  // Usernames are unique case-insensitively, so any casing finds the account.
  // The maximum is only there to keep the value usable as a DynamoDB key.
  username: z.string().trim().min(1).max(256),
  password: z.string().min(1),
})

// Compared against when there's no such user, so that answering takes as long.
// The hash of a random value, at the same cost as real ones.
const NO_USER_HASH = '$2b$12$o5/zj2rp.6fAqMX7Unme7ONkEisDB3GxjODvgDbiMk1b9p.E1oogW'

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (!isJsonRequest(event)) return notJson()

  const parsed = loginSchema.safeParse(parseJsonBody(event.body))
  if (!parsed.success) {
    return json(400, { error: 'all fields required' })
  }
  const { username, password } = parsed.data

  if (!(await recordLoginAttempt(username))) {
    return json(429, { error: 'too many attempts, try again in 15 minutes' })
  }

  // Same answer, after the same password work, whether the account is missing or
  // the password is wrong. Registration does still say when a name is taken.
  const user = await getUserByUsername(username)
  const matches = await bcrypt.compare(password, user?.passwordHash ?? NO_USER_HASH)
  if (!user || !matches) {
    return json(401, { error: 'invalid credentials' })
  }

  await clearLoginAttempts(username)
  return json(200, toPublicUser(user), [tokenCookie(issueToken(user.userId))])
}
