import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda'
import { issueToken, tokenCookie } from '../../lib/auth.js'
import { emailSchema } from '../../lib/credentials.js'
import { json, parseJsonBody } from '../../lib/http.js'
import { getUserByEmail, toPublicUser } from '../../lib/users.js'

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1),
})

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const raw = parseJsonBody(event.body)
  const parsed = loginSchema.safeParse(raw)
  if (!parsed.success) {
    return json(400, { error: 'all fields required' })
  }
  const { email, password } = parsed.data

  // Accounts made before emails were normalized may be stored with their
  // original casing; pass what was typed so they can still log in.
  const typed = (raw as { email?: unknown } | null)?.email
  const user = await getUserByEmail(email, typeof typed === 'string' ? typed.trim() : undefined)
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return json(401, { error: 'Invalid credentials' })
  }

  return json(200, toPublicUser(user), [tokenCookie(issueToken(user.userId))])
}
