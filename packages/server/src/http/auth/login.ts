import bcrypt from 'bcryptjs'
import { z } from 'zod'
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

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (!isJsonRequest(event)) return notJson()

  const parsed = loginSchema.safeParse(parseJsonBody(event.body))
  if (!parsed.success) {
    return json(400, { error: 'all fields required' })
  }
  const { username, password } = parsed.data

  if (!(await recordLoginAttempt(username))) {
    return json(429, { error: 'Too many attempts, try again in 15 minutes' })
  }

  // Same answer whether the account is missing or the password is wrong, so
  // login can't be used to find out which usernames exist.
  const user = await getUserByUsername(username)
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return json(401, { error: 'Invalid credentials' })
  }

  await clearLoginAttempts(username)
  return json(200, toPublicUser(user), [tokenCookie(issueToken(user.userId))])
}
