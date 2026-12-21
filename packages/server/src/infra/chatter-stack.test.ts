import { describe, expect, it } from 'vitest'
import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { ChatterStack } from '../../lib/chatter-stack.js'

// Skip esbuild bundling of the Lambda handlers — these tests only care about
// the hosting resources, and bundling every function makes them slow.
function synth(props: { domainName?: string; zoneName?: string; stage?: string; region?: string }) {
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

  it('attaches a certificate and aliases when a domain is set', () => {
    const template = synth({ domainName: 'chitchatter.link' })

    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'chitchatter.link',
      ValidationMethod: 'DNS',
    })
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ Aliases: ['chitchatter.link'] }),
    })
    template.resourceCountIs('AWS::Route53::RecordSet', 2)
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
  })

  it('rejects a domain outside the given hosted zone', () => {
    expect(() => synth({ domainName: 'staging.example.com', zoneName: 'chitchatter.link' })).toThrow(/not inside the hosted zone/)
  })
})

describe('ChatterStack same-origin API routing', () => {
  const distributionConfig = (template: Template) =>
    Object.values(template.findResources('AWS::CloudFront::Distribution'))[0].Properties.DistributionConfig

  it('routes /api/* through the distribution to the HTTP API, uncached, over HTTPS', () => {
    const config = distributionConfig(synth({}))

    expect(config.CacheBehaviors).toHaveLength(1)
    const [behavior] = config.CacheBehaviors
    expect(behavior.PathPattern).toBe('/api/*')
    expect(behavior.ViewerProtocolPolicy).toBe('https-only')
    expect(behavior.AllowedMethods).toEqual(['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'POST', 'DELETE'])
    // Managed CachingDisabled and AllViewerExceptHostHeader policies.
    expect(behavior.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad')
    expect(behavior.OriginRequestPolicyId).toBe('b689b0a8-53d0-40ab-baf2-68738e2966ac')
    expect(behavior.FunctionAssociations).toHaveLength(1)
  })

  it('does not route the WebSocket API through CloudFront', () => {
    // API Gateway rejects an upgrade arriving via CloudFront with a 403.
    const config = distributionConfig(synth({ stage: 'staging' }))

    expect(config.CacheBehaviors.map((b: { PathPattern: string }) => b.PathPattern)).not.toContain('/ws')
    expect((config.Origins as Array<{ OriginPath?: string }>).some((o) => o.OriginPath)).toBe(false)
  })

  it('tells the client the WebSocket URL through the ws-ticket function', () => {
    const template = synth({ stage: 'staging' })

    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ WS_URL: Match.anyValue() }) },
      Handler: Match.stringLikeRegexp('index.handler'),
    })
    const withWsUrl = Object.values(template.findResources('AWS::Lambda::Function')).filter(
      (f) => (f.Properties.Environment?.Variables ?? {}).WS_URL !== undefined,
    )
    expect(withWsUrl).toHaveLength(1)
  })

  it('serves client-side routes via a function on the client behavior, not distribution-wide error pages', () => {
    const config = distributionConfig(synth({}))

    // A distribution-level 403/404 -> index.html rewrite would also turn the
    // API's own 403/404 responses into HTML.
    expect(config.CustomErrorResponses).toBeUndefined()
    expect(config.DefaultCacheBehavior.FunctionAssociations).toHaveLength(1)
  })

  it('has no CORS configuration (the REST API is same-origin)', () => {
    const template = synth({})

    expect(JSON.stringify(template.toJSON())).not.toContain('CorsConfiguration')
  })
})

describe('ChatterStack password hashing', () => {
  // bcrypt is CPU-bound and Lambda CPU scales with memory; at the 128 MB
  // default a register/login took ~5.5s. Keep the two hashing functions big.
  const memoryOf = (template: Template, handlerName: string) => {
    const fns = Object.entries(template.findResources('AWS::Lambda::Function'))
      .filter(([logicalId]) => logicalId.startsWith(handlerName))
      .map(([, fn]) => fn.Properties.MemorySize as number | undefined)
    expect(fns).toHaveLength(1)
    return fns[0]
  }

  it('gives register and login a full vCPU', () => {
    const template = synth({})

    expect(memoryOf(template, 'RegisterFn')).toBeGreaterThanOrEqual(1769)
    expect(memoryOf(template, 'LoginFn')).toBeGreaterThanOrEqual(1769)
  })

  it('leaves the functions that do not hash at the default size', () => {
    const template = synth({})

    for (const name of ['LogoutFn', 'MeFn', 'WsTicketFn', 'HealthFn']) {
      expect(memoryOf(template, name)).toBeUndefined()
    }
  })
})

describe('ChatterStack live conversations', () => {
  it('indexes open sockets by user, so a new conversation can join them', () => {
    const template = synth({})

    const tables = Object.values(template.findResources('AWS::DynamoDB::Table'))
    const withIndex = tables.filter((t) =>
      (t.Properties.GlobalSecondaryIndexes ?? []).some(
        (g: { IndexName: string; KeySchema: Array<{ AttributeName: string; KeyType: string }> }) =>
          g.IndexName === 'ByUserIndex' && g.KeySchema.length === 1 && g.KeySchema[0].AttributeName === 'userId',
      ),
    )
    // ParticipantsTable has a ByUserIndex too (userId + conversationId); the
    // sockets table's index is the single-key one.
    const socketsIndex = withIndex.filter((t) =>
      t.Properties.KeySchema.some((k: { AttributeName: string }) => k.AttributeName === 'connectionId') &&
      t.Properties.KeySchema.length === 1,
    )
    expect(socketsIndex).toHaveLength(1)
  })

  it('gives only the create-conversation function the socket tables among the REST functions', () => {
    const template = synth({})

    const functions = Object.values(template.findResources('AWS::Lambda::Function'))
    const restWithSockets = functions.filter((f) => {
      const vars = f.Properties.Environment?.Variables ?? {}
      return vars.CONVERSATIONS_TABLE !== undefined && vars.CONNECTIONS_TABLE !== undefined
    })
    expect(restWithSockets).toHaveLength(1)
    const vars = restWithSockets[0].Properties.Environment.Variables
    expect(vars.CONNECTION_USERS_TABLE).toBeDefined()
  })

  it('lets that function query the by-user index and write connection rows', () => {
    const template = synth({})

    const policies = template.findResources('AWS::IAM::Policy')
    const [policy] = Object.entries(policies)
      .filter(([logicalId]) => logicalId.startsWith('CreateConversationFn'))
      .map(([, p]) => p)
    const statements = policy.Properties.PolicyDocument.Statement as Array<{ Action: string | string[]; Resource: unknown }>
    const actionsFor = (table: string) =>
      statements
        .filter((st) => JSON.stringify(st.Resource).includes(table))
        .flatMap((st) => (Array.isArray(st.Action) ? st.Action : [st.Action]))

    // Reads the sockets table, including its index (Query on .../index/*)...
    const socketTable = actionsFor('ConnectionUsersTable')
    expect(socketTable).toContain('dynamodb:Query')
    expect(JSON.stringify(statements.filter((st) => JSON.stringify(st.Resource).includes('ConnectionUsersTable')))).toContain('/index/*')
    // ...and can write, but not read, the conversation-membership table.
    const membership = actionsFor('ConnectionsTable')
    expect(membership).toContain('dynamodb:PutItem')
    expect(membership).not.toContain('dynamodb:Query')
  })
})
