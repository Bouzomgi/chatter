import { describe, expect, it, vi } from 'vitest'
import { loadJwtSecret } from './loadJwtSecret.js'

const GOOD = 'a-real-secret-that-is-comfortably-long-enough'

describe('loadJwtSecret', () => {
  it('reads the secret from the SSM parameter named by JWT_SECRET_PARAM', async () => {
    const fetchParameter = vi.fn().mockResolvedValue(GOOD)

    await expect(loadJwtSecret({ JWT_SECRET_PARAM: '/chatter/staging/jwt-secret' }, fetchParameter)).resolves.toBe(GOOD)
    expect(fetchParameter).toHaveBeenCalledWith('/chatter/staging/jwt-secret')
  })

  it('prefers the parameter over a JWT_SECRET that happens to be set', async () => {
    const fetchParameter = vi.fn().mockResolvedValue(GOOD)

    await expect(loadJwtSecret({ JWT_SECRET_PARAM: '/p', JWT_SECRET: 'x'.repeat(40) }, fetchParameter)).resolves.toBe(
      GOOD,
    )
  })

  it('falls back to JWT_SECRET for local runs and tests, without calling SSM', async () => {
    const fetchParameter = vi.fn()

    await expect(loadJwtSecret({ JWT_SECRET: GOOD }, fetchParameter)).resolves.toBe(GOOD)
    expect(fetchParameter).not.toHaveBeenCalled()
  })

  it('fails loudly when nothing is configured', async () => {
    await expect(loadJwtSecret({}, vi.fn())).rejects.toThrow(/not set/)
  })

  it('fails loudly on an empty or short parameter', async () => {
    await expect(loadJwtSecret({ JWT_SECRET_PARAM: '/p' }, vi.fn().mockResolvedValue(undefined))).rejects.toThrow(
      /not set/,
    )
    await expect(loadJwtSecret({ JWT_SECRET_PARAM: '/p' }, vi.fn().mockResolvedValue('short'))).rejects.toThrow(
      /too short/,
    )
  })

  it('passes SSM errors through (a missing parameter must not look like logged-out users)', async () => {
    const fetchParameter = vi.fn().mockRejectedValue(new Error('ParameterNotFound'))

    await expect(loadJwtSecret({ JWT_SECRET_PARAM: '/p' }, fetchParameter)).rejects.toThrow('ParameterNotFound')
  })
})
