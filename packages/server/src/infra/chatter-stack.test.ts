import { describe, expect, it } from 'vitest'
import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { ChatterStack } from '../../lib/chatter-stack.js'

// Skip esbuild bundling of the Lambda handlers — these tests only care about
// the hosting resources, and bundling every function makes them slow.
function synth(props: { domainName?: string; zoneName?: string; stage?: string; clientOrigin?: string; region?: string }) {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } })
  const stack = new ChatterStack(app, 'TestStack', {
    jwtSecret: 'test-secret-do-not-use-in-real-life-0123456789',
    env: props.domainName ? { account: '123456789012', region: props.region ?? 'us-east-1' } : undefined,
    ...props,
  })
  return Template.fromStack(stack)
}

describe('ChatterStack custom domain', () => {
  it('creates no certificate or DNS records without a domain', () => {
    const template = synth({})

    template.resourceCountIs('AWS::CertificateManager::Certificate', 0)
    template.resourceCountIs('AWS::Route53::RecordSet', 0)
  })

  it("defaults CORS to the stack's own CloudFront domain without a domain or origin", () => {
    const template = synth({})

    const [distributionId] = Object.keys(template.findResources('AWS::CloudFront::Distribution'))
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowOrigins: [{ 'Fn::Join': ['', ['https://', { 'Fn::GetAtt': [distributionId, 'DomainName'] }]] }],
      }),
    })
  })

  it('attaches a certificate, aliases, and a matching CORS origin when a domain is set', () => {
    const template = synth({ domainName: 'chitchatter.link' })

    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'chitchatter.link',
      ValidationMethod: 'DNS',
    })
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ Aliases: ['chitchatter.link'] }),
    })
    template.resourceCountIs('AWS::Route53::RecordSet', 2)
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({ AllowOrigins: ['https://chitchatter.link'] }),
    })
  })

  it('lets an explicit clientOrigin override the domain default', () => {
    const template = synth({ domainName: 'chitchatter.link', clientOrigin: 'https://www.chitchatter.link' })

    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({ AllowOrigins: ['https://www.chitchatter.link'] }),
    })
  })

  it('refuses a custom domain outside us-east-1', () => {
    expect(() => synth({ domainName: 'chitchatter.link', region: 'us-west-2' })).toThrow(/us-east-1/)
  })
})

describe('ChatterStack stages', () => {
  it('leaves prod untagged and keeps the prod WebSocket stage name', () => {
    const template = synth({})

    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', { StageName: 'prod' })
    expect(JSON.stringify(template.toJSON())).not.toContain('"Key":"stage"')
  })

  it('tags resources and names the WebSocket stage after a non-prod stage', () => {
    const template = synth({ stage: 'staging' })

    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', { StageName: 'staging' })
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      Tags: Match.arrayWith([{ Key: 'stage', Value: 'staging' }]),
    })
  })

  it('serves a subdomain from the parent hosted zone', () => {
    const template = synth({ stage: 'staging', domainName: 'staging.chitchatter.link', zoneName: 'chitchatter.link' })

    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'staging.chitchatter.link',
      ValidationMethod: 'DNS',
    })
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ Aliases: ['staging.chitchatter.link'] }),
    })
    template.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'staging.chitchatter.link.', Type: 'A' })
    template.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'staging.chitchatter.link.', Type: 'AAAA' })
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({ AllowOrigins: ['https://staging.chitchatter.link'] }),
    })
  })

  it('rejects a domain outside the given hosted zone', () => {
    expect(() => synth({ domainName: 'staging.example.com', zoneName: 'chitchatter.link' })).toThrow(/not inside the hosted zone/)
  })
})
