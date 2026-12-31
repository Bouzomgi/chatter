import path from 'path'
import { fileURLToPath } from 'url'
import { createHash } from 'crypto'
import { Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import { HttpLambdaAuthorizer, HttpLambdaResponseType } from 'aws-cdk-lib/aws-apigatewayv2-authorizers'
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import { expiringLogGroup } from './logs.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const STAGING_USER = 'staging'
export const ORIGIN_HEADER = 'x-origin-secret'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/**
 * Keeps a non-prod stage to whoever holds its access key. CloudFront asks for it
 * as a browser password (HTTP Basic), then tells the HTTP API the request came
 * through it with a header of its own, since the API's URL is public too. The
 * WebSocket needs a ticket from that API. Only hashes of the key are deployed.
 */
export function stagingLock(accessKey: string) {
  if (accessKey.length < 32) throw new Error('The staging access key must be at least 32 characters')
  const expected = sha256(`Basic ${Buffer.from(`${STAGING_USER}:${accessKey}`).toString('base64')}`)
  return { authorizationHash: expected, originSecret: sha256(`origin:${accessKey}`) }
}

export type StagingLock = ReturnType<typeof stagingLock>

/** The code of a CloudFront viewer-request function that runs `rewrite`, behind the lock if there is one. */
export function viewerRequestCode(rewrite: string, lock?: StagingLock): string {
  const check = lock
    ? `  var header = request.headers.authorization;
  if (!header || crypto.createHash('sha256').update(header.value).digest('hex') !== '${lock.authorizationHash}') {
    return {
      statusCode: 401,
      statusDescription: 'Unauthorized',
      headers: { 'www-authenticate': { value: 'Basic realm="staging"' } },
    };
  }
  delete request.headers.authorization;
`
    : ''
  return `${lock ? "var crypto = require('crypto');\n" : ''}function handler(event) {
  var request = event.request;
${check}  ${rewrite}
  return request;
}`
}

/** Refuses any HTTP API request that didn't come through CloudFront. */
export function originAuthorizer(scope: Construct, lock: StagingLock): HttpLambdaAuthorizer {
  const fn = new NodejsFunction(scope, 'OriginAuthorizerFn', {
    entry: path.join(__dirname, '../src/http/originAuthorizer.ts'),
    runtime: Runtime.NODEJS_24_X,
    architecture: Architecture.ARM_64,
    environment: { ORIGIN_SECRET: lock.originSecret },
    logGroup: expiringLogGroup(scope, 'OriginAuthorizerFnLogs'),
  })
  return new HttpLambdaAuthorizer('OriginAuthorizer', fn, {
    responseTypes: [HttpLambdaResponseType.SIMPLE],
    identitySource: [`$request.header.${ORIGIN_HEADER}`],
    resultsCacheTtl: Duration.minutes(5),
  })
}
