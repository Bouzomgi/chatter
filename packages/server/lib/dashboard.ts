import { Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import type { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2'
import type { IFunction } from 'aws-cdk-lib/aws-lambda'

interface DashboardSources {
  stage: string
  alarms: cloudwatch.IAlarm[]
  httpApi: HttpApi
  sendMessageFn: IFunction
}

/** One page showing how the app is used and whether it's healthy. */
export function addDashboard(scope: Construct, { stage, alarms, httpApi, sendMessageFn }: DashboardSources): void {
  const period = Duration.hours(1)

  // A metric counted from logs has no data when nothing matched: draw that as zero.
  const counted = (metricName: string, label: string) =>
    new cloudwatch.MathExpression({
      expression: `FILL(${metricName.toLowerCase()}, 0)`,
      label,
      period,
      usingMetrics: {
        [metricName.toLowerCase()]: new cloudwatch.Metric({
          namespace: `Chatter/${stage}`,
          metricName,
          statistic: 'Sum',
          period,
        }),
      },
    })

  const graph = (title: string, left: cloudwatch.IMetric[], width = 12) =>
    new cloudwatch.GraphWidget({ title, left, width })

  const dashboard = new cloudwatch.Dashboard(scope, 'Dashboard', {
    dashboardName: `Chatter-${stage}`,
    defaultInterval: Duration.days(7),
  })
  dashboard.addWidgets(new cloudwatch.AlarmStatusWidget({ title: 'Alarms', alarms, width: 24 }))
  dashboard.addWidgets(
    graph('Logins', [counted('SuccessfulLogins', 'succeeded'), counted('FailedLogins', 'failed')]),
    graph('New accounts', [counted('Registrations', 'registrations')])
  )
  dashboard.addWidgets(
    graph('REST requests', [
      httpApi.metricCount({ period, label: 'all' }),
      httpApi.metricClientError({ period, label: '4xx' }),
      httpApi.metricServerError({ period, label: '5xx' }),
    ]),
    graph('REST latency (ms)', [
      httpApi.metricLatency({ period, statistic: 'p50', label: 'median' }),
      httpApi.metricLatency({ period, statistic: 'p95', label: '95th percentile' }),
    ])
  )
  dashboard.addWidgets(
    graph('Messages', [
      sendMessageFn.metricInvocations({ period, label: 'sends' }),
      sendMessageFn.metricErrors({ period, label: 'errors' }),
      counted('DeliveryFailures', 'delivery failures'),
    ]),
    graph('Friction', [
      counted('ThrottledRequests', 'rate limited'),
      counted('ColdStarts', 'cold starts'),
      counted('SocketJoinFailures', 'socket join failures'),
    ])
  )
}
