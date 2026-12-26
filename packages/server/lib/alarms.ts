import path from 'path'
import { fileURLToPath } from 'url'
import { CfnOutput, Duration, Stack } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions'
import { FilterPattern, MetricFilter, type ILogGroup } from 'aws-cdk-lib/aws-logs'
import type { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2'
import * as iam from 'aws-cdk-lib/aws-iam'
import { Architecture, Runtime, type IFunction } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import * as sns from 'aws-cdk-lib/aws-sns'
import { LambdaSubscription } from 'aws-cdk-lib/aws-sns-subscriptions'
import { DELIVERY_FAILED } from '../src/lib/logMessages.js'
import { expiringLogGroup } from './logs.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

interface AlarmTargets {
  stage: string
  httpApi: HttpApi
  sendMessageFn: IFunction
  sendMessageLogs: ILogGroup
  onConnectFn: IFunction
}

/**
 * Alarms for "people can't log in, register or send". Every stage gets them, so a
 * PR's staging deploy proves they work. A stage posts to Discord only once its
 * webhook URL is in SSM; the URL is a secret, so it never lives in the repo.
 */
export function addAlarms(
  scope: Construct,
  { stage, httpApi, sendMessageFn, sendMessageLogs, onConnectFn }: AlarmTargets
): void {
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

  // Traffic is low enough that one failure is worth knowing about.
  const alarmOnAny = (id: string, description: string, metric: cloudwatch.Metric) => {
    const alarm = new cloudwatch.Alarm(scope, id, {
      metric,
      alarmDescription: description,
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      // No requests means no data points, which isn't a failure.
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    })
    alarm.addAlarmAction(new SnsAction(topic))
  }

  const period = Duration.minutes(5)
  alarmOnAny('HttpApiErrorsAlarm', 'A REST request answered 5xx', httpApi.metricServerError({ period }))
  alarmOnAny('SendMessageErrorsAlarm', 'sendMessage failed', sendMessageFn.metricErrors({ period }))
  alarmOnAny('OnConnectErrorsAlarm', 'Opening a WebSocket failed', onConnectFn.metricErrors({ period }))

  // sendMessage skips a failed delivery rather than erroring, so count its log line.
  const deliveryFailures = new MetricFilter(scope, 'DeliveryFailureFilter', {
    logGroup: sendMessageLogs,
    filterPattern: FilterPattern.literal(`"${DELIVERY_FAILED}"`),
    metricNamespace: `Chatter/${stage}`,
    metricName: 'DeliveryFailures',
  })
  alarmOnAny(
    'DeliveryFailuresAlarm',
    'A message was saved but not delivered live',
    deliveryFailures.metric({ period, statistic: 'Sum' })
  )

  new CfnOutput(scope, 'AlarmTopicArn', { value: topic.topicArn })
}
