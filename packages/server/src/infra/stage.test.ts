import { describe, expect, it } from 'vitest'
import { resolveStageConfig } from '../../lib/stage.js'

describe('resolveStageConfig', () => {
  it('defaults to the prod stack with its existing id', () => {
    expect(resolveStageConfig({})).toEqual({
      stage: 'prod',
      stackId: 'ChatterStack',
      domainName: undefined,
    })
  })

  it('passes DOMAIN_NAME through for prod, treating an empty string as unset', () => {
    expect(resolveStageConfig({ DOMAIN_NAME: 'chitchatter.link' })).toMatchObject({ domainName: 'chitchatter.link' })
    expect(resolveStageConfig({ DOMAIN_NAME: '' })).toMatchObject({ domainName: undefined })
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
    })
  })

  it('falls back to generated URLs for a non-prod stage with no DOMAIN_NAME', () => {
    expect(resolveStageConfig({ STAGE: 'staging' })).toMatchObject({
      stackId: 'ChatterStack-staging',
      domainName: undefined,
      zoneName: undefined,
    })
  })

  it.each(['Staging', '1abc', 'has_underscore', 'a.b', 'x'.repeat(21), '-lead'])(
    'rejects invalid stage %j',
    (stage) => {
      expect(() => resolveStageConfig({ STAGE: stage })).toThrow(/Invalid STAGE/)
    },
  )
})
