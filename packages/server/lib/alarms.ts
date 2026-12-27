import path from 'path'
import { fileURLToPath } from 'url'
import { CfnOutput, Duration, Stack } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions'
import { FilterPattern, type ILogGroup } from 'aws-cdk-lib/aws-logs'
import type { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2'
import * as iam from 'aws-cdk-lib/aws-iam'
import { Architecture, Runtime, type IFunction } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import * as sns from 'aws-cdk-lib/aws-sns'
import { LambdaSubscription } from 'aws-cdk-lib/aws-sns-subscriptions'
import { DELIVERY_FAILED, SOCKET_JOIN_FAILED } from '../src/lib/logMessages.js'
import { expiringLogGroup } from './logs.js'
import { countLines } from './metrics.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export type AlarmOn = (id: string, description: string, metric: cloudwatch.Metric, threshold?: number) => void

interface AlarmTargets {
  stage: string
  httpApi: HttpApi
  sendMessageFn: IFunction
  sendMessageLogs: ILogGroup
  onConnectFn: IFunction
  createConversationLogs: ILogGroup
  accessLogs: ILogGroup
}

/**
 * Alarms for "people can't log in, register, send or receive". The ones on AWS's own metrics
 * exist in every stage, so a PR's staging deploy proves they work. A stage posts to Discord only once its
 * webhook URL is in SSM; the URL is a secret, so it never lives in the repo.
 *
 * Returns a way to add alarms on the same topic, and the list of those added.
 */
export function addAlarms(scope: Construct, targets: AlarmTargets): { alarmOn: AlarmOn; alarms: cloudwatch.IAlarm[] } {
  const { stage, httpApi, sendMessageFn, sendMessageLogs, onConnectFn, createConversationLogs, accessLogs } = targets
  const topic = new sns.Topic(scope, 'AlarmTopic')

  const webhookParam = `/chatter/${stage}/discord-webhook`
  const notifyDiscordFn = new NodejsFunction(scope, 'NotifyDiscordFn', {
    entry: path.join(__dirname, '../src/alarms/notifyDiscord.ts'),
    runtime: Runtime.NODEJS_24_X,
    architecture: Architecture.ARM_64,
    timeout: Duration.seconds(10),
    environment: { DISCORD_WEBHOOK_PARAM: webhookParam },
    logGroup: expiringLogGroup(scope, 'NotifyDiscordFnLogs'),
  })
  notifyDiscordFn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [
        Stack.of(scope).formatArn({ service: 'ssm', resource: 'parameter', resourceName: webhookParam.slice(1) }),
      ],
    })
  )
  topic.addSubscription(new LambdaSubscription(notifyDiscordFn))

  const alarms: cloudwatch.IAlarm[] = []
  // Traffic is low enough that one failure is worth knowing about.
  const alarmOn: AlarmOn = (id, description, metric, threshold = 1) => {
    const alarm = new cloudwatch.Alarm(scope, id, {
      metric,
      alarmDescription: description,
      threshold,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      // No requests means no data points, which isn't a failure.
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    })
    alarm.addAlarmAction(new SnsAction(topic))
    alarms.push(alarm)
  }

  const period = Duration.minutes(5)
  alarmOn('HttpApiErrorsAlarm', 'A REST request answered 5xx', httpApi.metricServerError({ period }))
  alarmOn('SendMessageErrorsAlarm', 'sendMessage failed', sendMessageFn.metricErrors({ period }))
  alarmOn('OnConnectErrorsAlarm', 'Opening a WebSocket failed', onConnectFn.metricErrors({ period }))

  // Custom metrics and alarms cost money past CloudWatch's free 10 of each, so
  // the ones counted from logs exist only where someone is told about them.
  if (stage === 'prod') {
    // These two are logged and skipped rather than erroring, so count their log lines.
    const logged = (id: string, name: string, logGroup: ILogGroup, line: string) =>
      countLines(scope, id, stage, name, logGroup, FilterPattern.literal(`"${line}"`))
    alarmOn(
      'DeliveryFailuresAlarm',
      'A message was saved but not delivered live',
      logged('DeliveryFailureFilter', 'DeliveryFailures', sendMessageLogs, DELIVERY_FAILED)
    )
    alarmOn(
      'SocketJoinFailuresAlarm',
      'A new conversation will not update live until reload',
      logged('SocketJoinFailureFilter', 'SocketJoinFailures', createConversationLogs, SOCKET_JOIN_FAILED)
    )

    // Throttles are shared by everyone, so a flood can lock out real users. One
    // rejected request isn't worth a message; a run of them is.
    const throttled = FilterPattern.stringValue('$.status', '=', '429')
    alarmOn(
      'ThrottledRequestsAlarm',
      'Requests are being rate limited (429)',
      countLines(scope, 'ThrottledRequestFilter', stage, 'ThrottledRequests', accessLogs, throttled),
      10
    )
  }

  new CfnOutput(scope, 'AlarmTopicArn', { value: topic.topicArn })
  return { alarmOn, alarms }
}
