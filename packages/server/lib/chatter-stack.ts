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
import { Runtime } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs'
import { CfnStage, HttpApi, HttpMethod, WebSocketApi, WebSocketStage } from 'aws-cdk-lib/aws-apigatewayv2'
import {
  HttpLambdaIntegration,
  WebSocketLambdaIntegration,
} from 'aws-cdk-lib/aws-apigatewayv2-integrations'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export interface ChatterStackProps extends StackProps {
  /**
   * Signs and verifies auth JWTs. Defaults to an obviously-fake value so
   * `cdk synth` works in CI with no secrets configured — a real deploy must
   * override this (see the deploy pipeline step in CLAUDE.md's roadmap).
   */
  /**
   * Custom domain (e.g. `chitchatter.link` or `staging.chitchatter.link`) to
   * serve the client from. Must be the apex of a Route 53 hosted zone in this
   * account, or a name inside the zone given by `zoneName`. When set, the
   * stack issues a DNS-validated certificate, attaches it to the
   * distribution, and adds alias records. Requires the
   * stack to be deployed to us-east-1 (CloudFront only accepts certs there)
   * with a concrete `env`, since the zone is looked up at synth time.
   */
  domainName?: string
  /**
   * Apex of the Route 53 hosted zone to look up, when `domainName` is a
   * subdomain of it (e.g. zone `chitchatter.link`, domain
   * `staging.chitchatter.link`). Defaults to `domainName`, i.e. serving the
   * apex itself.
   */
  zoneName?: string
  /**
   * Which environment this stack is. `prod` (the default) is the original
   * stack and gets no extra tagging; any other value tags every resource with
   * `stage` and names the WebSocket stage after it.
   */
  stage?: string
}

// Table shapes mirror the data model in the Lambda design doc. Fields land
// as each feature is built — this stack starts with just the keys.
export class ChatterStack extends Stack {
  constructor(scope: Construct, id: string, props: ChatterStackProps) {
    super(scope, id, props)

    const stage = props.stage ?? 'prod'
    // Prod stays untagged so its template is unchanged by this feature.
    if (stage !== 'prod') Tags.of(this).add('stage', stage)

    // --- Data layer ---
    // Only prod holds data worth keeping. There, the tables that hold users,
    // conversations and messages are RETAINed (deleting or replacing the stack
    // leaves them behind instead of wiping them) and get point-in-time
    // recovery (restore to any second in the last 35 days). Every other stage
    // is disposable and cleans up after itself, and so are the connection
    // tables everywhere: they only describe sockets that are open right now.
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
        }
      : ephemeralDefaults

    const usersTable = new dynamodb.Table(this, 'UsersTable', {
      ...tableDefaults,
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
    })

    // DynamoDB has no unique-constraint concept outside of primary keys, so
    // email/username uniqueness is enforced by conditionally writing to
    // these reverse-lookup tables inside the same transaction as the user
    // record (see src/lib/users.ts). They also make login-by-email a single
    // lookup instead of a table scan.
    const usersByEmailTable = new dynamodb.Table(this, 'UsersByEmailTable', {
      ...tableDefaults,
      partitionKey: { name: 'email', type: dynamodb.AttributeType.STRING },
    })

    const usersByUsernameTable = new dynamodb.Table(this, 'UsersByUsernameTable', {
      ...tableDefaults,
      partitionKey: { name: 'username', type: dynamodb.AttributeType.STRING },
    })

    const participantsTable = new dynamodb.Table(this, 'ParticipantsTable', {
      ...tableDefaults,
      partitionKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
    })

    // The table's own key answers "who's in this conversation." $connect and
    // $disconnect need the reverse — "what conversations is this user in" —
    // to rejoin/leave rooms, which is exactly what a GSI is for.
    participantsTable.addGlobalSecondaryIndex({
      indexName: 'ByUserIndex',
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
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

    // Same uniqueness trick as UsersByEmail/UsersByUsername, applied to "does
    // a conversation with exactly this participant set already exist" — see
    // findOrCreateConversation() in src/lib/conversations.ts.
    const conversationsByKeyTable = new dynamodb.Table(this, 'ConversationsByKeyTable', {
      ...tableDefaults,
      partitionKey: { name: 'participantSetKey', type: dynamodb.AttributeType.STRING },
    })

    const connectionsTable = new dynamodb.Table(this, 'ConnectionsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'conversationId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // No Socket.io equivalent — exists because $disconnect only gets a bare
    // connectionId and needs a way back to the user (and from there, the
    // conversations) it belonged to.
    const connectionUsersTable = new dynamodb.Table(this, 'ConnectionUsersTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // The reverse lookup: "which sockets does this user have open." Creating a
    // conversation uses it to join the participants' already-open sockets to
    // the new conversation (see joinUsersConnectionsToConversation). A table,
    // not a GSI on the one above: a new GSI can't be queried while it
    // backfills, which fails requests right after a deploy.
    const userConnectionsTable = new dynamodb.Table(this, 'UserConnectionsTable', {
      ...ephemeralDefaults,
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
    })

    // --- API layer ---
    // No CORS config: the browser reaches this API through the client's own
    // origin (CloudFront /api/* -> here), so requests are same-origin. See the
    // distribution below.
    const httpApi = new HttpApi(this, 'HttpApi')

    const healthFn = new NodejsFunction(this, 'HealthFn', {
      entry: path.join(__dirname, '../src/http/health.ts'),
      runtime: Runtime.NODEJS_24_X,
    })
    httpApi.addRoutes({
      path: '/health',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('HealthIntegration', healthFn),
    })

    // The JWT secret lives in an SSM SecureString that's created by hand, once
    // per stage (see DEPLOY.md). Only its *name* goes into the functions'
    // environment, so the value is never in the CloudFormation template or the
    // Lambda configuration; each function reads it at cold start (see
    // src/lib/loadJwtSecret.ts).
    const jwtSecretParam = `/chatter/${stage}/jwt-secret`
    const grantJwtSecret = (fn: NodejsFunction) =>
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: jwtSecretParam.slice(1) })],
        }),
      )

    // The functions that read the secret do so with a top-level await, which
    // needs an ES module bundle (esbuild's default is CommonJS). The banner
    // gives bundled CommonJS dependencies (bcryptjs, jsonwebtoken) a `require`.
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

    // Lambda gives CPU in proportion to memory, and 1769 MB is one full vCPU.
    // bcrypt (cost 12, pure JS) is CPU-bound: at the 128 MB default it took
    // ~5.5s per register/login; with a full vCPU it's a fraction of that.
    // Billing is memory x duration, so the bigger size costs about the same.
    // Only the two functions that hash passwords need it.
    const HASHING_MEMORY_MB = 1769

    // Every function that signs or verifies a token gets the JWT-secret
    // environment, the ES-module bundle that needs, and read access to its
    // stage's one SSM parameter.
    const jwtFn = (name: string, entry: string, environment: Record<string, string>, memorySize?: number) => {
      const fn = new NodejsFunction(this, name, {
        entry: path.join(__dirname, entry),
        runtime: Runtime.NODEJS_24_X,
        timeout: Duration.seconds(10),
        memorySize,
        environment,
        bundling,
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

    usersTable.grantReadWriteData(registerFn)
    usersByEmailTable.grantReadWriteData(registerFn)
    usersByUsernameTable.grantReadWriteData(registerFn)

    usersTable.grantReadData(loginFn)
    usersByUsernameTable.grantReadData(loginFn)

    usersTable.grantReadData(meFn)
    // wsTicketFn only signs a token — no table access needed.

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

    // Throttling. API Gateway's account-wide default is thousands of requests
    // per second, so without this one client can hammer login/register as hard
    // as it likes. These limits are for the whole API, not per client, so a
    // flood can still make real users see 429s on the same route; they cap the
    // cost and the load, they don't single out the attacker (that would need a
    // WAF). Login and register are the expensive ones: each runs bcrypt on a
    // 1.7 GB Lambda for about 0.6s, so a sustained flood at the limit costs
    // about $137/month for login and $92/month for register, not unbounded.
    // Ordinary use (and the E2E suite) stays far under these.
    const stageSettings = httpApi.defaultStage!.node.defaultChild as CfnStage
    stageSettings.defaultRouteSettings = { throttlingRateLimit: 15, throttlingBurstLimit: 30 }
    // routeSettings is an untyped pass-through, so unlike the typed property
    // above it needs CloudFormation's own capitalised key names.
    stageSettings.routeSettings = {
      'POST /auth/login': { ThrottlingRateLimit: 3, ThrottlingBurstLimit: 10 },
      'POST /auth/register': { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 10 },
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
    userConnectionsTable.grantWriteData(onConnectFn)

    participantsTable.grantReadData(onDisconnectFn)
    connectionsTable.grantWriteData(onDisconnectFn)
    connectionUsersTable.grantReadWriteData(onDisconnectFn)
    userConnectionsTable.grantWriteData(onDisconnectFn)

    const sendMessageFn = wsFn('SendMessageFn', '../src/ws/sendMessage.ts')
    participantsTable.grantReadWriteData(sendMessageFn) // read to check membership, write for markUnreadForOthers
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
    })

    // postToConnection (the fan-out mechanism) is a call against this stage's
    // management API, not a DynamoDB permission — needs its own grant.
    webSocketStage.grantManagementApiAccess(sendMessageFn)

    // Told to the client by /auth/ws-ticket. Set here, after the stage exists;
    // the WebSocket API doesn't depend on this function, so there's no cycle.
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
    usersTable.grantReadWriteData(updateMeFn)

    usersTable.grantReadData(createConversationFn)
    participantsTable.grantReadWriteData(createConversationFn)
    conversationsTable.grantReadWriteData(createConversationFn)
    conversationsByKeyTable.grantReadWriteData(createConversationFn)
    // Joins the participants' open sockets to a new conversation.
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

    // --- Static client hosting ---
    // CDK only provisions the bucket and distribution — the actual build
    // artifacts are synced in by the deploy workflow (aws s3 sync + a
    // CloudFront invalidation), not by CDK itself. That decouples "infra
    // changed" deploys from "client code changed" deploys, and avoids the
    // ordering problem of needing the client already built (with this
    // stack's own API URLs baked in) before this stack finishes deploying.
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

    // The browser talks to this distribution for the client AND the REST API:
    // /api/* is forwarded to the HTTP API, which makes them same-origin. That
    // is what lets the httpOnly SameSite=Strict session cookie work (a cookie
    // set by a different site's API, like *.execute-api.amazonaws.com, is
    // rejected by browsers) and makes CORS unnecessary.
    //
    // The WebSocket API is deliberately NOT routed through here: API Gateway
    // answers 403 to an upgrade that arrives via CloudFront (a valid ticket
    // connects directly and 403s through CloudFront, while plain HTTP through
    // the same behavior works). It doesn't need to be: a WebSocket handshake
    // authenticates with the one-time ticket in its query string and browsers
    // apply neither cookie nor CORS rules to it. The client learns the URL
    // from /auth/ws-ticket (WS_URL below).
    const apiOrigin = new origins.HttpOrigin(Fn.select(2, Fn.split('/', httpApi.apiEndpoint)), {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
    })

    // The API's routes have no prefix (/auth/login, not /api/auth/login), so
    // the prefix CloudFront routed on is stripped before forwarding.
    const stripPrefixFn = new cloudfront.Function(this, 'StripApiPrefixFn', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  request.uri = request.uri.replace(/^\\/api(?=\\/|$)/, '') || '/';
  return request;
}`),
    })

    // React Router does client-side routing, so a path with no file in the
    // bucket (e.g. /settings on a hard refresh) must serve index.html. This
    // is done on the client behavior only: a distribution-level error
    // response would also rewrite the API's own 403/404 responses into HTML.
    const spaRewriteFn = new cloudfront.Function(this, 'SpaRewriteFn', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  if (request.uri.indexOf('.') === -1) request.uri = '/index.html';
  return request;
}`),
    })

    // Uncached, everything forwarded (cookies, query string, headers — except
    // Host, which must be the origin's own for API Gateway to route it).
    const apiBehavior = (origin: origins.HttpOrigin): cloudfront.BehaviorOptions => ({
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      functionAssociations: [{ function: stripPrefixFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
    })

    // Same headers as AWS's managed SECURITY_HEADERS policy, plus a CSP. The
    // page loads only its own bundle and Google Fonts, and talks to its own
    // origin (/api) and the WebSocket API (reached directly, so it has to be
    // allowed by name).
    const clientHeaders = new cloudfront.ResponseHeadersPolicy(this, 'ClientHeaders', {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            // Inline styles: React style props and Vite's CSS injection.
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src https://fonts.gstatic.com",
            // data: for small assets Vite inlines (avatars).
            "img-src 'self' data: blob:",
            `connect-src 'self' wss://*.execute-api.${this.region}.amazonaws.com`,
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'self'",
          ].join('; '),
        },
        strictTransportSecurity: {
          override: true,
          accessControlMaxAge: Duration.days(365),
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
    }

    // --- Outputs ---
    // Consumed by the deploy workflow: build the client against the API
    // URLs, then sync it to the bucket and invalidate the distribution.
    new CfnOutput(this, 'HttpApiUrl', { value: httpApi.apiEndpoint })
    new CfnOutput(this, 'WebSocketUrl', { value: webSocketStage.url })
    new CfnOutput(this, 'ClientBucketName', { value: clientBucket.bucketName })
    new CfnOutput(this, 'ClientDistributionId', { value: distribution.distributionId })
    new CfnOutput(this, 'ClientDistributionDomain', { value: distribution.distributionDomainName })
    new CfnOutput(this, 'ApiUrl', { value: `https://${props.domainName ?? distribution.distributionDomainName}/api` })
    // Table names, for the staging E2E cleanup script (bin/cleanup-e2e.ts),
    // which reads them from the deploy's outputs file.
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
