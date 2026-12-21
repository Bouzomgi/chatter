import { describe, expect, it } from 'vitest'
import { resolveStageConfig } from '../../lib/stage.js'

describe('resolveStageConfig', () => {
  it('defaults to the prod stack with its existing id', () => {
    expect(resolveStageConfig({})).toEqual({
      stage: 'prod',
      stackId: 'ChatterStack',
      domainName: undefined,
      clientOrigin: undefined,
    })
  })

  it('passes DOMAIN_NAME and CLIENT_ORIGIN through for prod, treating empty strings as unset', () => {
    expect(resolveStageConfig({ DOMAIN_NAME: 'chitchatter.link', CLIENT_ORIGIN: 'https://www.chitchatter.link' })).toMatchObject({
      domainName: 'chitchatter.link',
      clientOrigin: 'https://www.chitchatter.link',
    })
    expect(resolveStageConfig({ DOMAIN_NAME: '', CLIENT_ORIGIN: '' })).toMatchObject({
      domainName: undefined,
      clientOrigin: undefined,
    })
  })

  it('treats STAGE=prod the same as unset', () => {
    expect(resolveStageConfig({ STAGE: 'prod' }).stackId).toBe('ChatterStack')
  })

  it('serves a non-prod stage from <stage>.<DOMAIN_NAME> in the same zone', () => {
    expect(resolveStageConfig({ STAGE: 'staging', DOMAIN_NAME: 'chitchatter.link' })).toEqual({
      stage: 'staging',
      stackId: 'ChatterStack-staging',
      domainName: 'staging.chitchatter.link',
      zoneName: 'chitchatter.link',
      clientOrigin: undefined,
    })
  })

  it('falls back to generated URLs for a non-prod stage with no DOMAIN_NAME', () => {
    expect(resolveStageConfig({ STAGE: 'staging' })).toMatchObject({
      stackId: 'ChatterStack-staging',
      domainName: undefined,
      zoneName: undefined,
    })
  })

  it("never applies prod's CLIENT_ORIGIN to a non-prod stage", () => {
    expect(
      resolveStageConfig({ STAGE: 'staging', DOMAIN_NAME: 'chitchatter.link', CLIENT_ORIGIN: 'https://chitchatter.link' })
        .clientOrigin,
    ).toBeUndefined()
  })

  it.each(['Staging', '1abc', 'has_underscore', 'a.b', 'x'.repeat(21), '-lead'])('rejects invalid stage %j', (stage) => {
    expect(() => resolveStageConfig({ STAGE: stage })).toThrow(/Invalid STAGE/)
  })
})
