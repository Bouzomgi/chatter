import { describe, expect, it } from 'vitest'
import { MIN_SECRET_LENGTH, resolveJwtSecret, UNSAFE_DEV_SECRET, validateJwtSecret } from './jwtSecret.js'

const GOOD = 'a-real-secret-that-is-comfortably-long-enough'

describe('validateJwtSecret', () => {
  it('accepts a long enough secret', () => {
    expect(validateJwtSecret(GOOD)).toBe(GOOD)
  })

  it('accepts exactly the minimum length', () => {
    const secret = 'x'.repeat(MIN_SECRET_LENGTH)
    expect(validateJwtSecret(secret)).toBe(secret)
  })

  it('rejects a missing or empty secret', () => {
    expect(() => validateJwtSecret(undefined)).toThrow(/not set/)
    expect(() => validateJwtSecret('')).toThrow(/not set/)
  })

  it('rejects a secret shorter than the minimum', () => {
    expect(() => validateJwtSecret('x'.repeat(MIN_SECRET_LENGTH - 1))).toThrow(/too short/)
  })

  it('rejects the development placeholder, even though it is long enough', () => {
    expect(UNSAFE_DEV_SECRET.length).toBeGreaterThanOrEqual(MIN_SECRET_LENGTH)
    expect(() => validateJwtSecret(UNSAFE_DEV_SECRET)).toThrow(/placeholder/)
  })
})

describe('resolveJwtSecret (what the CDK app passes to the stack)', () => {
  it('uses a valid JWT_SECRET', () => {
    expect(resolveJwtSecret({ JWT_SECRET: GOOD })).toBe(GOOD)
  })

  it('rejects a real deploy with no secret', () => {
    expect(() => resolveJwtSecret({})).toThrow(/not set/)
  })

  it('rejects a short secret even when synth is allowed to use the placeholder', () => {
    expect(() => resolveJwtSecret({ JWT_SECRET: 'short', CDK_ALLOW_UNSAFE_SECRET: '1' })).toThrow(/too short/)
  })

  it('hands out the placeholder only when synth explicitly allows it', () => {
    expect(resolveJwtSecret({ CDK_ALLOW_UNSAFE_SECRET: '1' })).toBe(UNSAFE_DEV_SECRET)
    expect(() => resolveJwtSecret({ CDK_ALLOW_UNSAFE_SECRET: '0' })).toThrow(/not set/)
  })
})
