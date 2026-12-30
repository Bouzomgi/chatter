import { createRequire } from 'module'
import { App } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it, vi } from 'vitest'
import { ChatterStack } from '../../lib/chatter-stack.js'
import { stagingLock, viewerRequestCode } from '../../lib/staging-lock.js'
import { handler as authorize } from '../http/originAuthorizer.js'

const KEY = 'k'.repeat(64)

function synth(props: { stage: string; accessKey?: string }) {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } })
  return Template.fromStack(new ChatterStack(app, 'TestStack', props))
}

const run = (code: string, authorization?: string) =>
  new Function('require', 'event', `${code}\nreturn handler(event)`)(createRequire(import.meta.url), {
    request: { uri: '/settings', headers: authorization ? { authorization: { value: authorization } } : {} },
  })

const basic = (user: string, key: string) => `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}`

describe('staging lock', () => {
  const code = viewerRequestCode("request.uri = '/index.html';", stagingLock(KEY))

  it('lets the key through, rewriting as before and not forwarding the password', () => {
    expect(run(code, basic('staging', KEY))).toEqual({ uri: '/index.html', headers: {} })
  })

  it.each([
    ['no password', undefined],
    ['the wrong key', basic('staging', 'x'.repeat(64))],
    ['the wrong user', basic('admin', KEY)],
  ])('asks for a password given %s', (_name, header) => {
    expect(run(code, header)).toMatchObject({
      statusCode: 401,
      headers: { 'www-authenticate': { value: 'Basic realm="staging"' } },
    })
  })

  it('refuses a key too short to be random', () => {
    expect(() => stagingLock('password')).toThrow('at least 32')
  })

  it('locks a non-prod site and its API, without deploying the key', () => {
    const template = synth({ stage: 'staging', accessKey: KEY })

    for (const route of Object.values(template.findResources('AWS::ApiGatewayV2::Route'))) {
      if (String(route.Properties.RouteKey).includes(' ')) expect(route.Properties.AuthorizationType).toBe('CUSTOM')
    }
    expect(JSON.stringify(template.toJSON())).toContain(stagingLock(KEY).originSecret)
    expect(JSON.stringify(template.toJSON())).not.toContain(KEY)
  })

  it.each([
    ['prod, even with a key', { stage: 'prod', accessKey: KEY }],
    ['a stage with no key', { stage: 'staging' }],
  ])('leaves %s open', (_name, props) => {
    const template = synth(props)

    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 0)
    expect(JSON.stringify(template.toJSON())).not.toContain('www-authenticate')
  })

  it('authorizes only CloudFront, which sends the secret header', async () => {
    vi.stubEnv('ORIGIN_SECRET', 'secret')
    const event = (value?: string) => ({ headers: value ? { 'x-origin-secret': value } : {} }) as never

    expect(await authorize(event('secret'))).toEqual({ isAuthorized: true })
    expect(await authorize(event('wrong!'))).toEqual({ isAuthorized: false })
    expect(await authorize(event())).toEqual({ isAuthorized: false })
    vi.unstubAllEnvs()
  })
})
