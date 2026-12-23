import { describe, expect, it } from 'vitest'
import { MIN_SECRET_LENGTH, validateJwtSecret } from './jwtSecret.js'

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
})
