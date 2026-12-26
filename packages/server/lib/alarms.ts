import { CfnOutput, Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions'
import type { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2'
import type { IFunction } from 'aws-cdk-lib/aws-lambda'
import * as sns from 'aws-cdk-lib/aws-sns'

interface AlarmTargets {
  httpApi: HttpApi
  sendMessageFn: IFunction
  onConnectFn: IFunction
}

/**
 * Alarms for "people can't log in, register or send". Every stage gets them, so a
 * PR's staging deploy proves they work; only subscribed topics notify anyone, and
 * subscriptions are made by hand so no email address lives in the repo.
 */
export function addAlarms(scope: Construct, { httpApi, sendMessageFn, onConnectFn }: AlarmTargets): void {
  const topic = new sns.Topic(scope, 'AlarmTopic')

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

  new CfnOutput(scope, 'AlarmTopicArn', { value: topic.topicArn })
}
