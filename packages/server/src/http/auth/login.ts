import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda'
import { issueToken, tokenCookie } from '../../lib/auth.js'
import { json, parseJsonBody } from '../../lib/http.js'
import { getUserByUsername, toPublicUser } from '../../lib/users.js'

const loginSchema = z.object({
  // Usernames are unique case-insensitively, so any casing finds the account.
  username: z.string().trim().min(1),
  password: z.string().min(1),
})

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const parsed = loginSchema.safeParse(parseJsonBody(event.body))
  if (!parsed.success) {
    return json(400, { error: 'all fields required' })
  }
  const { username, password } = parsed.data

  // Same answer whether the account is missing or the password is wrong, so
  // login can't be used to find out which usernames exist.
  const user = await getUserByUsername(username)
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return json(401, { error: 'Invalid credentials' })
  }

  return json(200, toPublicUser(user), [tokenCookie(issueToken(user.userId))])
}
