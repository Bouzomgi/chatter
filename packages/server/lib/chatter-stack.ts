import path from 'path'
import { fileURLToPath } from 'url'
import { CfnOutput, Fn, Stack, StackProps, RemovalPolicy, Duration, Tags } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs'
import { CfnStage, HttpApi, HttpMethod, WebSocketApi, WebSocketStage } from 'aws-cdk-lib/aws-apigatewayv2'
import { HttpLambdaIntegration, WebSocketLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations'
import { addAlarms } from './alarms.js'
import { addBudget } from './budget.js'
import { addDashboard } from './dashboard.js'
import { addDomainRecords } from './domain-records.js'
import { addHealthCheck } from './health-check.js'
import { expiringLogGroup } from './logs.js'
import { ORIGIN_HEADER, originAuthorizer, stagingLock, viewerRequestCode } from './staging-lock.js'
import { addUsageMetrics } from './metrics.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

interface ChatterStackProps extends StackProps {
  /** Locks a non-prod stage to holders of this key (lib/staging-lock.ts). */
  accessKey?: string
  /**
   * Custom domain to serve the client from: the apex of a Route 53 hosted zone
   * in this account, or a name inside `zoneName`. Needs us-east-1 (CloudFront
   * only accepts certs there) and a concrete `env`, since the zone is looked up
   * at synth time.
   */
  domainName?: string
  /** Apex of the hosted zone to look up when `domainName` is a subdomain of it. Defaults to `domainName`. */
  zoneName?: string
  /** `prod` (the default) gets no tagging; any other value tags every resource and names the WebSocket stage. */
  stage?: string
}

export class ChatterStack extends Stack {
  constructor(scope: Construct, id: string, props: ChatterStackProps) {
    super(scope, id, props)

    const stage = props.stage ?? 'prod'
    if (stage !== 'prod') Tags.of(this).add('stage', stage)

    // --- Data layer ---
    // Only prod's data is worth keeping: RETAINed on stack deletion, with
    // point-in-time recovery. Other stages are disposable, and so are the
    // connection tables everywhere (they only describe sockets open right now).
    const keepData = stage === 'prod'
    const ephemeralDefaults = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    }
    const tableDefaults = keepData
      ? {
          billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
          removalPolicy: RemovalPolicy.RETAIN,
          pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
          deletionProtection: true,
        }
      : ephemeralDefaults

    const usersTable = new dynamodb.Table(this, 'UsersTable', {
      ...tableDefaults,
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
    })

    // Lists every user alphabetically, a page at a time. Every user shares the
    // one partition key (see USER_LIST_KEY), which is fine for a list this
    // small and written only at registration.
    usersTable.addGlobalSecondaryIndex({
      indexName: 'ByUsernameIndex',
      partitionKey: { name: 'listKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'usernameLower', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: ['username', 'avatarIndex'],
    })

    // Reverse-lookup tables enforcing email/username uniqueness (src/lib/users.ts).
    // UsersByUsername is also the login lookup.
    const usersByEmailTable = new dynamodb.Table(this, 'UsersByEmailTable', {
      ...tableDefaults,
      partitionKey: { name: 'email', type: dynamodb.AttributeType.STRING },
    })

    const usersByUsernameTable = new dynamodb.Table(this, 'UsersByUsernameTable', {
      ...tableDefaults,
      partitionKey: { name: 'username', type: dynamodb.AttributeType.STRING },
    })

    // Wrong-password counts per username (src/lib/loginAttempts.ts), gone within minutes.
    const loginAttemptsTable = new dynamodb.Table(this, 'LoginAttemptsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'username', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // Messages per user per minute (src/lib/messageLimit.ts).
    const messageCountsTable = new dynamodb.Table(this, 'MessageCountsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'userMinute', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // Accounts created per day (src/lib/users.ts).
    const signupCountsTable = new dynamodb.Table(this, 'SignupCountsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'day', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    const participantsTable = new dynamodb.Table(this, 'ParticipantsTable', {
      ...tableDefaults,
      partitionKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
    })

    // The reverse of the table key: which conversations a user is in ($connect rejoins them).
    participantsTable.addGlobalSecondaryIndex({
      indexName: 'ByUserIndex',
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    })

    // A user's conversations, newest activity first, a page at a time. Each row
    // carries a copy of the conversation's latest message, so the list needs no
    // per-conversation lookup. A conversation with no messages has no
    // lastActivityAt and so isn't in the index, which is also why the list hides it.
    participantsTable.addGlobalSecondaryIndex({
      indexName: 'ByActivityIndex',
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'lastActivityAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    })

    const messagesTable = new dynamodb.Table(this, 'MessagesTable', {
      ...tableDefaults,
      partitionKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sortKey', type: dynamodb.AttributeType.STRING }, // createdAt#messageId
    })

    const conversationsTable = new dynamodb.Table(this, 'ConversationsTable', {
      ...tableDefaults,
      partitionKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
    })

    // Uniqueness for "a conversation with exactly this set of people" (findOrCreateConversation).
    const conversationsByKeyTable = new dynamodb.Table(this, 'ConversationsByKeyTable', {
      ...tableDefaults,
      partitionKey: { name: 'participantSetKey', type: dynamodb.AttributeType.STRING },
    })

    // New conversations per user per day (src/lib/conversations.ts).
    const conversationCountsTable = new dynamodb.Table(this, 'ConversationCountsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'userDay', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    const connectionsTable = new dynamodb.Table(this, 'ConnectionsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // $disconnect only gets a connectionId; this maps it back to the user.
    const connectionUsersTable = new dynamodb.Table(this, 'ConnectionUsersTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // A user's open sockets. A table rather than a GSI on ConnectionsTable: a new
    // GSI can't be queried while it backfills, which fails requests after a deploy.
    const userConnectionsTable = new dynamodb.Table(this, 'UserConnectionsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // --- API layer ---
    // No CORS: the API is reached through the client's own origin (see the distribution).
    const lock = stage !== 'prod' && props.accessKey ? stagingLock(props.accessKey) : undefined
    const httpApi = new HttpApi(this, 'HttpApi', {
      defaultAuthorizer: lock && originAuthorizer(this, lock),
    })

    const healthFn = new NodejsFunction(this, 'HealthFn', {
      entry: path.join(__dirname, '../src/http/health.ts'),
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      logGroup: expiringLogGroup(this, 'HealthFnLogs'),
    })
    httpApi.addRoutes({
      path: '/health',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('HealthIntegration', healthFn),
    })

    // The JWT secret is an SSM SecureString created by hand (see ARCHITECTURE.md). Only its
    // name goes in the function environment, so the value never reaches the
    // template or function config.
    const jwtSecretParam = `/chatter/${stage}/jwt-secret`
    const grantJwtSecret = (fn: NodejsFunction) =>
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: jwtSecretParam.slice(1) })],
        })
      )

    // ESM for the top-level await that reads the secret; the banner gives bundled CommonJS deps a `require`.
    const bundling = {
      format: OutputFormat.ESM,
      banner: "import { createRequire } from 'module';const require = createRequire(import.meta.url);",
    }

    const authEnv = {
      JWT_SECRET_PARAM: jwtSecretParam,
      USERS_TABLE: usersTable.tableName,
      USERS_BY_EMAIL_TABLE: usersByEmailTable.tableName,
      USERS_BY_USERNAME_TABLE: usersByUsernameTable.tableName,
    }

    // 1769 MB is one full vCPU. bcrypt is CPU-bound: ~5.5s at the 128 MB default,
    // far less here, and cost (memory x duration) comes out about the same.
    const HASHING_MEMORY_MB = 1769
    // Everything else mostly waits on DynamoDB, but the 128 MB default is so
    // little CPU that cold starts, and the work around those waits, drag.
    const DEFAULT_MEMORY_MB = 512

    // Functions that sign or verify tokens: ESM bundle plus read access to the secret.
    const jwtFn = (
      name: string,
      entry: string,
      environment: Record<string, string>,
      memorySize = DEFAULT_MEMORY_MB
    ) => {
      const fn = new NodejsFunction(this, name, {
        entry: path.join(__dirname, entry),
        runtime: Runtime.NODEJS_24_X,
        // Graviton: about 20% cheaper per GB-second. Everything is pure JS
        // (bcryptjs, no native modules), so the bundle is the same.
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(10),
        memorySize,
        environment,
        bundling,
        logGroup: expiringLogGroup(this, `${name}Logs`),
      })
      grantJwtSecret(fn)
      return fn
    }

    const authFn = (name: string, entry: string, memorySize?: number) => jwtFn(name, entry, authEnv, memorySize)

    const registerFn = authFn('RegisterFn', '../src/http/auth/register.ts', HASHING_MEMORY_MB)
    const loginFn = authFn('LoginFn', '../src/http/auth/login.ts', HASHING_MEMORY_MB)
    const logoutFn = authFn('LogoutFn', '../src/http/auth/logout.ts')
    const meFn = authFn('MeFn', '../src/http/auth/me.ts')
    const wsTicketFn = authFn('WsTicketFn', '../src/http/auth/wsTicket.ts')

    // A new user is only ever put, never read or changed.
    usersTable.grant(registerFn, 'dynamodb:PutItem')
    usersByEmailTable.grantReadWriteData(registerFn)
    usersByUsernameTable.grantReadWriteData(registerFn)
    signupCountsTable.grantWriteData(registerFn)
    registerFn.addEnvironment('SIGNUP_COUNTS_TABLE', signupCountsTable.tableName)
    // Every browser test run on staging registers its own users, so it gets far more.
    registerFn.addEnvironment('SIGNUPS_PER_DAY', stage === 'prod' ? '50' : '5000')

    usersTable.grantReadData(loginFn)
    usersByUsernameTable.grantReadData(loginFn)
    loginFn.addEnvironment('LOGIN_ATTEMPTS_TABLE', loginAttemptsTable.tableName)
    loginAttemptsTable.grantWriteData(loginFn)

    usersTable.grantReadData(meFn)
    // wsTicketFn only signs a token, so needs no table access.

    httpApi.addRoutes({
      path: '/auth/register',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('RegisterIntegration', registerFn),
    })
    httpApi.addRoutes({
      path: '/auth/login',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('LoginIntegration', loginFn),
    })
    httpApi.addRoutes({
      path: '/auth/logout',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('LogoutIntegration', logoutFn),
    })
    httpApi.addRoutes({
      path: '/auth/me',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('MeIntegration', meFn),
    })
    httpApi.addRoutes({
      path: '/auth/ws-ticket',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('WsTicketIntegration', wsTicketFn),
    })

    // Throttling is for everyone together, not per client: it caps cost and load
    // but can't single out an attacker (that needs a WAF), so real users can see
    // 429s in a flood. In practice the default limit behaves as one shared by
    // every route without its own, so it has to fit all of them. Login and register are the expensive routes
    // (bcrypt, ~0.6s on 1.7 GB), so a sustained flood at their limits costs
    // about $110/month and $73/month.
    const stageSettings = httpApi.defaultStage!.node.defaultChild as CfnStage
    stageSettings.defaultRouteSettings = { throttlingRateLimit: 15, throttlingBurstLimit: 30 }
    // Untyped pass-through, so it needs CloudFormation's capitalised keys.
    stageSettings.routeSettings = {
      'POST /auth/login': { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
      'POST /auth/register': { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 10 },
    }

    const accessLogs = expiringLogGroup(this, 'HttpApiAccessLogs')
    // One line per request, to find which route failed or was slow. Only the route
    // pattern is logged: no paths, query strings, IP addresses or user details.
    stageSettings.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({
        time: '$context.requestTime',
        requestId: '$context.requestId',
        route: '$context.routeKey',
        status: '$context.status',
        latencyMs: '$context.responseLatency',
        integrationLatencyMs: '$context.integrationLatency',
        // Matches the request ID in the function's own log.
        lambdaRequestId: '$context.integration.requestId',
        error: '$context.integrationErrorMessage',
      }),
    }

    // --- WebSocket layer ---
    const wsEnv = {
      JWT_SECRET_PARAM: jwtSecretParam,
      PARTICIPANTS_TABLE: participantsTable.tableName,
      MESSAGES_TABLE: messagesTable.tableName,
      CONNECTIONS_TABLE: connectionsTable.tableName,
      CONNECTION_USERS_TABLE: connectionUsersTable.tableName,
      USER_CONNECTIONS_TABLE: userConnectionsTable.tableName,
    }

    const wsFn = (name: string, entry: string) => jwtFn(name, entry, wsEnv)

    const onConnectFn = wsFn('OnConnectFn', '../src/ws/onConnect.ts')
    const onDisconnectFn = wsFn('OnDisconnectFn', '../src/ws/onDisconnect.ts')

    participantsTable.grantReadData(onConnectFn)
    connectionsTable.grantWriteData(onConnectFn)
    connectionUsersTable.grantWriteData(onConnectFn)
    userConnectionsTable.grantReadWriteData(onConnectFn) // read to count the user's open sockets

    participantsTable.grantReadData(onDisconnectFn)
    connectionsTable.grantWriteData(onDisconnectFn)
    connectionUsersTable.grantReadWriteData(onDisconnectFn)
    userConnectionsTable.grantWriteData(onDisconnectFn)

    const sendMessageFn = wsFn('SendMessageFn', '../src/ws/sendMessage.ts')
    sendMessageFn.addEnvironment('MESSAGE_COUNTS_TABLE', messageCountsTable.tableName)
    messageCountsTable.grantWriteData(sendMessageFn)
    participantsTable.grantReadWriteData(sendMessageFn) // read to check membership, write for recordMessage
    messagesTable.grantWriteData(sendMessageFn)
    connectionsTable.grantReadWriteData(sendMessageFn) // read to fan out, write to drop stale connections
    connectionUsersTable.grantReadWriteData(sendMessageFn) // read to identify the sender, write to drop stale ones
    userConnectionsTable.grantWriteData(sendMessageFn) // drop stale ones

    const webSocketApi = new WebSocketApi(this, 'WebSocketApi', {
      connectRouteOptions: { integration: new WebSocketLambdaIntegration('OnConnectIntegration', onConnectFn) },
      disconnectRouteOptions: {
        integration: new WebSocketLambdaIntegration('OnDisconnectIntegration', onDisconnectFn),
      },
    })
    webSocketApi.addRoute('sendMessage', {
      integration: new WebSocketLambdaIntegration('SendMessageIntegration', sendMessageFn),
    })

    const webSocketStage = new WebSocketStage(this, 'WebSocketStage', {
      webSocketApi,
      stageName: stage,
      autoDeploy: true,
      // For all clients together, over every route: a cap on cost, like the HTTP API's.
      throttle: { rateLimit: 20, burstLimit: 40 },
    })

    // postToConnection is a management API call, not a DynamoDB permission.
    webSocketStage.grantManagementApiAccess(sendMessageFn)

    // Handed to the client by /auth/ws-ticket. Set after the stage exists; no cycle.
    wsTicketFn.addEnvironment('WS_URL', webSocketStage.url)

    // --- REST: users/conversations ---
    const restEnv = {
      JWT_SECRET_PARAM: jwtSecretParam,
      USERS_TABLE: usersTable.tableName,
      PARTICIPANTS_TABLE: participantsTable.tableName,
      MESSAGES_TABLE: messagesTable.tableName,
      CONVERSATIONS_TABLE: conversationsTable.tableName,
      CONVERSATIONS_BY_KEY_TABLE: conversationsByKeyTable.tableName,
    }

    const restFn = (name: string, entry: string) => jwtFn(name, entry, restEnv)

    const getUsersFn = restFn('GetUsersFn', '../src/http/users/getUsers.ts')
    const updateMeFn = restFn('UpdateMeFn', '../src/http/users/updateMe.ts')
    const createConversationFn = restFn('CreateConversationFn', '../src/http/conversations/createConversation.ts')
    const getConversationsFn = restFn('GetConversationsFn', '../src/http/conversations/getConversations.ts')
    const getMessagesFn = restFn('GetMessagesFn', '../src/http/conversations/getMessages.ts')
    const markReadFn = restFn('MarkReadFn', '../src/http/conversations/markRead.ts')

    usersTable.grantReadData(getUsersFn)
    usersTable.grant(updateMeFn, 'dynamodb:UpdateItem')

    usersTable.grantReadData(createConversationFn)
    participantsTable.grantReadWriteData(createConversationFn)
    conversationsTable.grantReadWriteData(createConversationFn)
    conversationsByKeyTable.grantReadWriteData(createConversationFn)
    createConversationFn.addEnvironment('CONVERSATION_COUNTS_TABLE', conversationCountsTable.tableName)
    conversationCountsTable.grantWriteData(createConversationFn)
    // Joins the participants' open sockets to the new conversation.
    createConversationFn.addEnvironment('CONNECTIONS_TABLE', connectionsTable.tableName)
    createConversationFn.addEnvironment('USER_CONNECTIONS_TABLE', userConnectionsTable.tableName)
    userConnectionsTable.grantReadData(createConversationFn)
    connectionsTable.grantWriteData(createConversationFn)

    usersTable.grantReadData(getConversationsFn)
    participantsTable.grantReadData(getConversationsFn)
    messagesTable.grantReadData(getConversationsFn)
    conversationsTable.grantReadData(getConversationsFn)

    participantsTable.grantReadData(getMessagesFn)
    messagesTable.grantReadData(getMessagesFn)
    conversationsTable.grantReadData(getMessagesFn)

    participantsTable.grantReadWriteData(markReadFn)

    httpApi.addRoutes({
      path: '/users',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('GetUsersIntegration', getUsersFn),
    })
    httpApi.addRoutes({
      path: '/users/me',
      methods: [HttpMethod.PUT],
      integration: new HttpLambdaIntegration('UpdateMeIntegration', updateMeFn),
    })
    httpApi.addRoutes({
      path: '/conversations',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('CreateConversationIntegration', createConversationFn),
    })
    httpApi.addRoutes({
      path: '/conversations',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('GetConversationsIntegration', getConversationsFn),
    })
    httpApi.addRoutes({
      path: '/conversations/{id}/messages',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('GetMessagesIntegration', getMessagesFn),
    })
    httpApi.addRoutes({
      path: '/conversations/{id}/read',
      methods: [HttpMethod.PATCH],
      integration: new HttpLambdaIntegration('MarkReadIntegration', markReadFn),
    })

    const { alarmOn, alarms, notifyFn } = addAlarms(this, {
      webSocketApiId: webSocketApi.apiId,
      stage,
      httpApi,
      sendMessageFn,
      sendMessageLogs: sendMessageFn.logGroup,
      onConnectFn,
      onDisconnectFn,
      createConversationLogs: createConversationFn.logGroup,
      accessLogs,
    })
    // After addAlarms, so that every function exists.
    const functions = this.node.findAll().filter((c) => c instanceof NodejsFunction)
    addUsageMetrics(
      this,
      stage,
      accessLogs,
      functions.map((fn) => fn.logGroup)
    )

    // The budget covers the whole account, so only one stack declares it.
    if (stage === 'prod') addBudget(this, notifyFn)

    // --- Static client hosting ---
    // CDK only provisions these; the deploy workflow syncs the build in and invalidates.
    const clientBucket = new s3.Bucket(this, 'ClientBucket', {
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    })

    let zone: route53.IHostedZone | undefined
    let certificate: acm.ICertificate | undefined
    if (props.domainName) {
      if (this.region !== 'us-east-1') {
        throw new Error('A custom domain requires deploying to us-east-1 (CloudFront certificates must live there)')
      }
      const zoneName = props.zoneName ?? props.domainName
      if (props.domainName !== zoneName && !props.domainName.endsWith(`.${zoneName}`)) {
        throw new Error(`domainName "${props.domainName}" is not inside the hosted zone "${zoneName}"`)
      }
      zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: zoneName })
      certificate = new acm.Certificate(this, 'ClientCertificate', {
        domainName: props.domainName,
        validation: acm.CertificateValidation.fromDns(zone),
      })
    }

    // The client and REST API share this distribution (/api/* goes to the HTTP
    // API), so they're same-origin: that's what lets the SameSite=Strict cookie
    // work and makes CORS unnecessary.
    //
    // The WebSocket API is deliberately not routed through here: API Gateway
    // answers 403 to an upgrade arriving via CloudFront. It doesn't need to be;
    // the handshake authenticates with the ticket in its query string.
    const apiOrigin = new origins.HttpOrigin(Fn.select(2, Fn.split('/', httpApi.apiEndpoint)), {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      customHeaders: lock && { [ORIGIN_HEADER]: lock.originSecret },
    })

    // The API's routes have no /api prefix, so strip it before forwarding.
    const stripPrefixFn = new cloudfront.Function(this, 'StripApiPrefixFn', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        viewerRequestCode("request.uri = request.uri.replace(/^\\/api(?=\\/|$)/, '') || '/';", lock)
      ),
    })

    // Paths with no file (e.g. /settings on refresh) serve index.html for React
    // Router. Done on the client behavior only: a distribution-level error
    // response would also rewrite the API's 403/404s.
    const spaRewriteFn = new cloudfront.Function(this, 'SpaRewriteFn', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        viewerRequestCode("if (request.uri.indexOf('.') === -1) request.uri = '/index.html';", lock)
      ),
    })

    // Uncached, everything forwarded except Host, which API Gateway needs to be its own.
    const apiBehavior = (origin: origins.HttpOrigin): cloudfront.BehaviorOptions => ({
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      functionAssociations: [{ function: stripPrefixFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
    })

    // AWS's managed SECURITY_HEADERS plus a CSP. The WebSocket API is reached
    // directly, so connect-src has to allow it by name.
    const clientHeaders = new cloudfront.ResponseHeadersPolicy(this, 'ClientHeaders', {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            // Inline styles: React style props, Vite's CSS injection.
            "style-src 'self' 'unsafe-inline'",
            "font-src 'self'",
            // data: for small assets Vite inlines (avatars).
            "img-src 'self' data: blob:",
            `connect-src 'self' wss://${webSocketApi.apiId}.execute-api.${this.region}.amazonaws.com`,
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'self'",
          ].join('; '),
        },
        strictTransportSecurity: {
          override: true,
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { override: true, frameOption: cloudfront.HeadersFrameOption.SAMEORIGIN },
        referrerPolicy: {
          override: true,
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
        },
        xssProtection: { override: true, protection: true, modeBlock: true },
      },
    })

    const distribution = new cloudfront.Distribution(this, 'ClientDistribution', {
      domainNames: props.domainName ? [props.domainName] : undefined,
      certificate,
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(clientBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [{ function: spaRewriteFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        responseHeadersPolicy: clientHeaders,
      },
      additionalBehaviors: {
        '/api/*': apiBehavior(apiOrigin),
      },
    })

    if (zone && props.domainName) {
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution))
      new route53.ARecord(this, 'ClientAliasA', { zone, recordName: props.domainName, target })
      new route53.AaaaRecord(this, 'ClientAliasAAAA', { zone, recordName: props.domainName, target })
      // Only the stack that owns the apex, so that stages don't fight over them.
      if (!props.zoneName || props.zoneName === props.domainName) addDomainRecords(this, zone)
    }

    // Added after the usage metrics, so its cold starts aren't counted with users'.
    if (stage === 'prod') {
      addHealthCheck(this, `https://${props.domainName ?? distribution.distributionDomainName}`, alarmOn)
    }
    // After the health check, so that it lists every alarm.
    addDashboard(this, { stage, alarms, httpApi, sendMessageFn })

    // --- Outputs ---
    // The deploy workflow and smoke tests read these.
    new CfnOutput(this, 'HttpApiUrl', { value: httpApi.apiEndpoint })
    new CfnOutput(this, 'WebSocketUrl', { value: webSocketStage.url })
    new CfnOutput(this, 'ClientBucketName', { value: clientBucket.bucketName })
    new CfnOutput(this, 'ClientDistributionId', { value: distribution.distributionId })
    new CfnOutput(this, 'ClientDistributionDomain', { value: distribution.distributionDomainName })
    new CfnOutput(this, 'ApiUrl', { value: `https://${props.domainName ?? distribution.distributionDomainName}/api` })
    // Table names for bin/cleanup-e2e.ts.
    new CfnOutput(this, 'UsersTableName', { value: usersTable.tableName })
    new CfnOutput(this, 'UsersByEmailTableName', { value: usersByEmailTable.tableName })
    new CfnOutput(this, 'UsersByUsernameTableName', { value: usersByUsernameTable.tableName })
    new CfnOutput(this, 'ParticipantsTableName', { value: participantsTable.tableName })
    new CfnOutput(this, 'ConversationsTableName', { value: conversationsTable.tableName })
    new CfnOutput(this, 'ConversationsByKeyTableName', { value: conversationsByKeyTable.tableName })
    new CfnOutput(this, 'MessagesTableName', { value: messagesTable.tableName })
    new CfnOutput(this, 'ClientUrl', { value: `https://${props.domainName ?? distribution.distributionDomainName}` })
  }
}
