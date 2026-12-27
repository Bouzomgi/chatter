import path from 'path'
import { fileURLToPath } from 'url'
import { Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as events from 'aws-cdk-lib/aws-events'
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets'
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import type { AlarmOn } from './alarms.js'
import { expiringLogGroup } from './logs.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * The other alarms only see real requests; this one makes its own. It runs in the
 * app's region, so it can't report that the whole region is down.
 */
export function addHealthCheck(scope: Construct, siteUrl: string, alarmOn: AlarmOn): void {
  const fn = new NodejsFunction(scope, 'HealthCheckFn', {
    entry: path.join(__dirname, '../src/alarms/healthCheck.ts'),
    runtime: Runtime.NODEJS_24_X,
    architecture: Architecture.ARM_64,
    // Room for both attempts to time out.
    timeout: Duration.seconds(20),
    environment: { SITE_URL: siteUrl },
    logGroup: expiringLogGroup(scope, 'HealthCheckFnLogs'),
  })

  const period = Duration.minutes(5)
  new events.Rule(scope, 'HealthCheckSchedule', {
    schedule: events.Schedule.rate(period),
    // The handler already tries twice.
    targets: [new LambdaFunction(fn, { retryAttempts: 0 })],
  })
  alarmOn('HealthCheckAlarm', 'The site or API is not answering', fn.metricErrors({ period }))
}
