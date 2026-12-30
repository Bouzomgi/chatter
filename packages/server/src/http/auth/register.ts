import { randomInt } from 'node:crypto'
import bcrypt from 'bcryptjs'
import * as z from 'zod'
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda'
import { issueToken, tokenCookie } from '../../lib/auth.js'
import { emailSchema, newPasswordSchema, usernameSchema } from '../../lib/credentials.js'
import { isJsonRequest, json, notJson, parseJsonBody } from '../../lib/http.js'
import { createUser, toPublicUser, SignupsClosedError, UsernameOrEmailTakenError } from '../../lib/users.js'

const registerSchema = z.object({
  username: usernameSchema,
  email: emailSchema,
  password: newPasswordSchema,
})

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (!isJsonRequest(event)) return notJson()

  const parsed = registerSchema.safeParse(parseJsonBody(event.body))
  if (!parsed.success) {
    // Missing fields and bad values both land here; the first issue's message
    // says which rule failed.
    const missing = parsed.error.issues.some((i) => i.code === 'invalid_type')
    return json(400, { error: missing ? 'all fields required' : parsed.error.issues[0].message })
  }
  const { username, email, password } = parsed.data

  const passwordHash = await bcrypt.hash(password, 12)
  const avatarIndex = randomInt(9)

  try {
    const user = await createUser({ username, email, passwordHash, avatarIndex })
    return json(201, toPublicUser(user), [tokenCookie(issueToken(user.userId))])
  } catch (err) {
    if (err instanceof UsernameOrEmailTakenError) {
      return json(409, { error: 'username or email taken' })
    }
    if (err instanceof SignupsClosedError) {
      return json(429, { error: 'no more sign-ups today, try again tomorrow' })
    }
    throw err
  }
}
