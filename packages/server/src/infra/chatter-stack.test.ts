import { describe, expect, it } from 'vitest'
import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { ChatterStack } from '../../lib/chatter-stack.js'
import { DELIVERY_FAILED } from '../lib/logMessages.js'

// Skip esbuild bundling of the Lambda handlers: slow, and irrelevant here.
function synth(props: { domainName?: string; zoneName?: string; stage?: string; region?: string }) {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } })
  const stack = new ChatterStack(app, 'TestStack', {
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
    template.hasResourceProperties('AWS::Route53::RecordSet', { Type: 'A' })
    template.hasResourceProperties('AWS::Route53::RecordSet', { Type: 'AAAA' })
  })

  it('says the domain sends no mail and only Amazon issues its certificates', () => {
    const template = synth({ domainName: 'chitchatter.link' })

    template.hasResourceProperties('AWS::Route53::RecordSet', { Type: 'TXT', ResourceRecords: ['"v=spf1 -all"'] })
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Type: 'TXT',
      ResourceRecords: [Match.stringLikeRegexp('v=DMARC1; p=reject')],
    })
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Type: 'CAA',
      ResourceRecords: ['0 issue "amazon.com"'],
    })
  })

  it('leaves the apex records to the stack that owns the apex', () => {
    const template = synth({ stage: 'staging', domainName: 'staging.chitchatter.link', zoneName: 'chitchatter.link' })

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
    expect(() => synth({ domainName: 'staging.example.com', zoneName: 'chitchatter.link' })).toThrow(
      /not inside the hosted zone/
    )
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
      (f) => (f.Properties.Environment?.Variables ?? {}).WS_URL !== undefined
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

describe('ChatterStack function memory', () => {
  // Lambda CPU scales with memory, and bcrypt is CPU-bound: keep the hashing functions big.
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

  it('gives the other API functions 512 MB, and leaves the health check at the default', () => {
    const template = synth({})

    for (const name of ['LogoutFn', 'MeFn', 'WsTicketFn', 'SendMessageFn', 'OnConnectFn', 'GetMessagesFn']) {
      expect(memoryOf(template, name)).toBe(512)
    }
    expect(memoryOf(template, 'HealthFn')).toBeUndefined()
  })
})

describe('ChatterStack live conversations', () => {
  const tablesNamed = (template: Template, name: string) =>
    Object.entries(template.findResources('AWS::DynamoDB::Table')).filter(([id]) => id.startsWith(name))

  it('keeps a table of open sockets by user, so a new conversation can join them', () => {
    const [[, table]] = tablesNamed(synth({}), 'UserConnectionsTable')

    expect(table.Properties.KeySchema).toEqual([
      { AttributeName: 'userId', KeyType: 'HASH' },
      { AttributeName: 'connectionId', KeyType: 'RANGE' },
    ])
  })

  it('does not add an index to the sockets table', () => {
    // A new GSI can't be queried while it backfills (see the stack), so the
    // sockets table must stay index-free.
    const [[, sockets]] = tablesNamed(synth({}), 'ConnectionUsersTable')

    expect(sockets.Properties.GlobalSecondaryIndexes).toBeUndefined()
  })

  it('gives only the create-conversation function the socket tables among the REST functions', () => {
    const template = synth({})

    const functions = Object.values(template.findResources('AWS::Lambda::Function'))
    const restWithSockets = functions.filter((f) => {
      const vars = f.Properties.Environment?.Variables ?? {}
      return vars.CONVERSATIONS_TABLE !== undefined && vars.CONNECTIONS_TABLE !== undefined
    })
    expect(restWithSockets).toHaveLength(1)
    expect(restWithSockets[0].Properties.Environment.Variables.USER_CONNECTIONS_TABLE).toBeDefined()
  })

  it('lets that function read the by-user table and write connection rows, no more', () => {
    const template = synth({})

    const policies = template.findResources('AWS::IAM::Policy')
    const [policy] = Object.entries(policies)
      .filter(([logicalId]) => logicalId.startsWith('CreateConversationFn'))
      .map(([, p]) => p)
    const statements = policy.Properties.PolicyDocument.Statement as Array<{
      Action: string | string[]
      Resource: unknown
    }>
    // Match the quoted logical id so 'ConnectionsTable' doesn't also match
    // inside 'UserConnectionsTable'.
    const actionsFor = (table: string) =>
      statements
        .filter((st) => JSON.stringify(st.Resource).includes(`"${table}`))
        .flatMap((st) => (Array.isArray(st.Action) ? st.Action : [st.Action]))

    const byUser = actionsFor('UserConnectionsTable')
    expect(byUser).toContain('dynamodb:Query')
    expect(byUser).not.toContain('dynamodb:PutItem')
    // Writes, but can't read, the conversation-membership table.
    const membership = actionsFor('ConnectionsTable')
    expect(membership).toContain('dynamodb:PutItem')
    expect(membership).not.toContain('dynamodb:Query')
  })

  it('lets $connect, $disconnect and sendMessage maintain the by-user table', () => {
    const template = synth({})

    const policies = template.findResources('AWS::IAM::Policy')
    for (const fn of ['OnConnectFn', 'OnDisconnectFn', 'SendMessageFn']) {
      const [policy] = Object.entries(policies)
        .filter(([logicalId]) => logicalId.startsWith(fn))
        .map(([, p]) => p)
      const statements = policy.Properties.PolicyDocument.Statement as Array<{
        Action: string | string[]
        Resource: unknown
      }>
      const actions = statements
        .filter((st) => JSON.stringify(st.Resource).includes('UserConnectionsTable'))
        .flatMap((st) => (Array.isArray(st.Action) ? st.Action : [st.Action]))
      expect(actions, fn).toContain(fn === 'OnConnectFn' ? 'dynamodb:PutItem' : 'dynamodb:DeleteItem')
    }
  })
})

describe('ChatterStack API throttling', () => {
  // Login and register run bcrypt on a large Lambda, so they get tight limits;
  // everything else shares a looser default. See the comment in the stack.
  it('throttles the whole HTTP API and login/register more tightly', () => {
    const template = synth({})

    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: { ThrottlingRateLimit: 15, ThrottlingBurstLimit: 30 },
      RouteSettings: {
        'POST /auth/login': { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
        'POST /auth/register': { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 10 },
      },
    })
  })
})

describe('ChatterStack Lambda runtime', () => {
  // AWS deprecates Node runtimes on a schedule (see issue #64); a function left
  // on an old one would eventually stop being deployable. Every function the
  // stack defines should be on the same, current runtime.
  it('runs every function on nodejs24.x', () => {
    const template = synth({})
    const runtimes = Object.values(template.findResources('AWS::Lambda::Function')).map((fn) => fn.Properties.Runtime)

    expect(runtimes.length).toBeGreaterThan(0)
    expect(new Set(runtimes)).toEqual(new Set(['nodejs24.x']))
  })

  // arm64 bills about 20% less per GB-second. Every function is pure JS, so one
  // added with a native module would need x86 deliberately. CDK's own
  // auto-delete helper for the client bucket is skipped: it's CDK-managed, x86,
  // and only runs when the stack is deleted.
  it('runs every function of ours on arm64', () => {
    const template = synth({})
    const ours = Object.entries(template.findResources('AWS::Lambda::Function'))
      .filter(([id]) => !id.startsWith('CustomS3AutoDelete'))
      .map(([, fn]) => fn.Properties.Architectures)

    expect(ours.length).toBeGreaterThan(0)
    for (const a of ours) expect(a).toEqual(['arm64'])
  })
})

describe('ChatterStack pagination indexes', () => {
  it('indexes users alphabetically under one list key, projecting only what the list shows', () => {
    synth({}).hasResourceProperties('AWS::DynamoDB::Table', {
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: 'ByUsernameIndex',
          KeySchema: [
            { AttributeName: 'listKey', KeyType: 'HASH' },
            { AttributeName: 'usernameLower', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'INCLUDE', NonKeyAttributes: ['username', 'avatarIndex'] },
        }),
      ]),
    })
  })

  it("indexes a user's conversations by last activity, with the row's data", () => {
    synth({}).hasResourceProperties('AWS::DynamoDB::Table', {
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: 'ByActivityIndex',
          KeySchema: [
            { AttributeName: 'userId', KeyType: 'HASH' },
            { AttributeName: 'lastActivityAt', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        }),
      ]),
    })
  })
})

describe('ChatterStack data protection', () => {
  const DATA_TABLES = [
    'UsersTable',
    'UsersByEmailTable',
    'UsersByUsernameTable',
    'ParticipantsTable',
    'MessagesTable',
    'ConversationsTable',
    'ConversationsByKeyTable',
  ]
  const CONNECTION_TABLES = ['ConnectionsTable', 'ConnectionUsersTable', 'UserConnectionsTable']

  function tablesByLogicalPrefix(template: Template, names: string[]) {
    const tables = template.findResources('AWS::DynamoDB::Table')
    return names.map((name) => {
      const id = Object.keys(tables).find((key) => key.startsWith(name))
      expect(id, `${name} is in the template`).toBeDefined()
      return tables[id!]
    })
  }

  it('retains prod data tables and turns on point-in-time recovery', () => {
    for (const table of tablesByLogicalPrefix(synth({}), DATA_TABLES)) {
      expect(table.DeletionPolicy).toBe('Retain')
      expect(table.UpdateReplacePolicy).toBe('Retain')
      expect(table.Properties.PointInTimeRecoverySpecification).toEqual({ PointInTimeRecoveryEnabled: true })
      expect(table.Properties.DeletionProtectionEnabled).toBe(true)
    }
  })

  // A new logical ID or key schema makes CloudFormation put an empty table in
  // the old one's place. If this fails, plan to move the data; don't just update it.
  it('keeps each prod data table where its data is', () => {
    const tables = synth({}).findResources('AWS::DynamoDB::Table')
    const identity = Object.entries(tables)
      .filter(([id]) => DATA_TABLES.some((name) => id.startsWith(name)))
      .map(([id, t]) => `${id} ${t.Properties.KeySchema.map((k: { AttributeName: string }) => k.AttributeName)}`)
      .sort()

    expect(identity).toMatchInlineSnapshot(`
      [
        "ConversationsByKeyTable50F654DC participantSetKey",
        "ConversationsTableCD91EB96 conversationId",
        "MessagesTable05B58A27 conversationId,sortKey",
        "ParticipantsTable064D2F22 conversationId,userId",
        "UsersByEmailTableC10D86B0 email",
        "UsersByUsernameTable58AD8EB4 username",
        "UsersTable9725E9C8 userId",
      ]
    `)
  })

  it('keeps the connection tables disposable even in prod', () => {
    for (const table of tablesByLogicalPrefix(synth({}), CONNECTION_TABLES)) {
      expect(table.DeletionPolicy).toBe('Delete')
      expect(table.Properties.PointInTimeRecoverySpecification).toBeUndefined()
    }
  })

  it('leaves every table disposable and unbacked-up outside prod', () => {
    for (const table of tablesByLogicalPrefix(synth({ stage: 'staging' }), [...DATA_TABLES, ...CONNECTION_TABLES])) {
      expect(table.DeletionPolicy).toBe('Delete')
      expect(table.Properties.PointInTimeRecoverySpecification).toBeUndefined()
    }
  })
})

describe('ChatterStack security headers', () => {
  // AWS's managed SecurityHeadersPolicy.
  const SECURITY_HEADERS_POLICY_ID = '67f7725c-6f97-4210-82d7-5512b31e9d03'

  it('attaches the managed security headers policy to the API behavior', () => {
    const config = Object.values(synth({}).findResources('AWS::CloudFront::Distribution'))[0].Properties
      .DistributionConfig

    for (const behavior of config.CacheBehaviors) {
      expect(behavior.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS_POLICY_ID)
    }
  })

  it('attaches a custom policy with a CSP to the client behavior', () => {
    const template = synth({})
    const config = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0].Properties
      .DistributionConfig
    const policies = Object.entries(template.findResources('AWS::CloudFront::ResponseHeadersPolicy'))

    expect(policies).toHaveLength(1)
    expect(config.DefaultCacheBehavior.ResponseHeadersPolicyId).toEqual({ Ref: policies[0][0] })

    const headers = policies[0][1].Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig
    const csp = headers.ContentSecurityPolicy.ContentSecurityPolicy
    expect(JSON.stringify(csp)).toContain("script-src 'self'")
    expect(JSON.stringify(csp)).toContain("object-src 'none'")
    expect(headers.StrictTransportSecurity.AccessControlMaxAgeSec).toBe(31536000)
    expect(headers.FrameOptions.FrameOption).toBe('SAMEORIGIN')
    expect(headers.ContentTypeOptions.Override).toBe(true)
  })
})

describe('ChatterStack table-name outputs', () => {
  // bin/cleanup-e2e.ts reads these from the deploy's outputs file.
  it.each([
    'UsersTableName',
    'UsersByEmailTableName',
    'UsersByUsernameTableName',
    'ParticipantsTableName',
    'ConversationsTableName',
    'ConversationsByKeyTableName',
    'MessagesTableName',
  ])('exports %s', (name) => {
    expect(synth({}).findOutputs(name)).toHaveProperty(name)
  })
})

describe('ChatterStack alarms', () => {
  const everyStage = [
    '5xx',
    'DeliveryFailures',
    'Errors',
    'Errors',
    'Errors',
    'SocketJoinFailures',
    'ThrottledRequests',
    'Throttles',
    'Throttles',
  ]

  it.each([
    // The extra 'Errors' is the health check's; the counts are the traffic alarms.
    ['prod', [...everyStage, 'Errors', 'Count', 'MessageCount']],
    ['staging', everyStage],
  ])('notifies the topic from the alarms in %s', (stage, expected) => {
    const template = synth({ stage })
    const [topicId] = Object.keys(template.findResources('AWS::SNS::Topic'))
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm'))

    expect(alarms.map((a) => a.Properties.MetricName).sort()).toEqual([...expected].sort())
    for (const { Properties } of alarms) {
      expect(Properties).toMatchObject({
        Statistic: 'Sum',
        Period: 300,
        Threshold: { ThrottledRequests: 10, Count: 500, MessageCount: 2000 }[Properties.MetricName as string] ?? 1,
        EvaluationPeriods: 1,
        TreatMissingData: 'notBreaching',
        AlarmActions: [{ Ref: topicId }],
      })
    }
  })

  it('counts the delivery failures sendMessage logs', () => {
    synth({}).hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: `"${DELIVERY_FAILED}"`,
      LogGroupName: { Ref: Match.stringLikeRegexp('^SendMessageFnLogs') },
      MetricTransformations: [Match.objectLike({ MetricNamespace: 'Chatter/prod' })],
    })
  })

  it('counts logins, registrations and cold starts', () => {
    const template = synth({})
    const names = Object.values(template.findResources('AWS::Logs::MetricFilter')).map(
      (f) => f.Properties.MetricTransformations[0].MetricName
    )
    const functions = template.findResources('AWS::Lambda::Function', { Properties: { Architectures: ['arm64'] } })

    expect(names).toEqual(expect.arrayContaining(['SuccessfulLogins', 'FailedLogins', 'Registrations']))
    // All but the health check, whose cold starts no user waits for.
    expect(names.filter((n) => n === 'ColdStarts')).toHaveLength(Object.keys(functions).length - 1)
  })

  it('checks the site every 5 minutes, in prod only', () => {
    const template = synth({ domainName: 'chitchatter.link' })

    template.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(5 minutes)' })
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: { SITE_URL: 'https://chitchatter.link' } },
    })
    synth({ stage: 'staging' }).resourceCountIs('AWS::Events::Rule', 0)
  })

  it.each(['prod', 'staging'])("has a dashboard showing %s's own alarms and counted metrics", (stage) => {
    const template = synth({ stage })
    template.hasResourceProperties('AWS::CloudWatch::Dashboard', { DashboardName: `Chatter-${stage}` })
    const body = JSON.stringify(Object.values(template.findResources('AWS::CloudWatch::Dashboard'))[0])

    for (const id of Object.keys(template.findResources('AWS::CloudWatch::Alarm'))) expect(body).toContain(id)
    for (const filter of Object.values(template.findResources('AWS::Logs::MetricFilter')))
      expect(body).toContain(filter.Properties.MetricTransformations[0].MetricName)
    expect(body).toContain(`Chatter/${stage}`)
  })

  it.each(['prod', 'staging'])("posts to Discord using %s's own webhook parameter", (stage) => {
    const template = synth({ stage })

    template.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'lambda' })
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: { DISCORD_WEBHOOK_PARAM: `/chatter/${stage}/discord-webhook` } },
    })
  })

  it('subscribes no address from code, and outputs the topic to add one to', () => {
    const template = synth({})

    template.resourcePropertiesCountIs('AWS::SNS::Subscription', { Protocol: 'email' }, 0)
    expect(template.findOutputs('AlarmTopicArn')).toHaveProperty('AlarmTopicArn')
  })
})

describe('ChatterStack table expiry', () => {
  it.each([
    'ConnectionsTable',
    'ConnectionUsersTable',
    'UserConnectionsTable',
    'LoginAttemptsTable',
    'MessageCountsTable',
    'ConversationCountsTable',
    'SignupCountsTable',
  ])('sweeps expired rows from %s', (prefix) => {
    const tables = Object.entries(synth({}).findResources('AWS::DynamoDB::Table')).filter(([id]) =>
      id.startsWith(prefix)
    )

    expect(tables).toHaveLength(1)
    expect(tables[0][1].Properties.TimeToLiveSpecification).toEqual({ AttributeName: 'expiresAt', Enabled: true })
  })

  it('does not expire the data tables', () => {
    const tables = Object.entries(synth({}).findResources('AWS::DynamoDB::Table')).filter(
      ([id]) => !/^(Connection|UserConnections|LoginAttempts|MessageCounts|ConversationCounts|SignupCounts)/.test(id)
    )

    expect(tables.length).toBeGreaterThan(0)
    for (const [, table] of tables) expect(table.Properties.TimeToLiveSpecification).toBeUndefined()
  })
})

describe('ChatterStack logging', () => {
  const template = synth({})

  it('gives every bundled function a log group that expires', () => {
    // CDK's own helper functions have no architecture set, unlike ours.
    const functions = Object.values(
      template.findResources('AWS::Lambda::Function', { Properties: { Architectures: ['arm64'] } })
    )
    const groups = Object.values(template.findResources('AWS::Logs::LogGroup'))

    expect(functions.length).toBeGreaterThan(0)
    for (const fn of functions) expect(fn.Properties.LoggingConfig?.LogGroup).toBeDefined()
    for (const group of groups) expect(group.Properties.RetentionInDays).toBe(30)
  })

  it('writes HTTP API access logs', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AccessLogSettings: { DestinationArn: Match.anyValue(), Format: Match.stringLikeRegexp('routeKey') },
    })
  })
})

describe('ChatterStack abuse limits', () => {
  it('throttles the WebSocket stage', () => {
    synth({}).hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: 'prod',
      DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
    })
  })

  it('budgets the account from prod only', () => {
    synth({}).resourceCountIs('AWS::Budgets::Budget', 1)
    synth({ stage: 'staging' }).resourceCountIs('AWS::Budgets::Budget', 0)
  })
})
