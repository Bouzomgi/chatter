import { Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import type * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import { FilterPattern, MetricFilter, type IFilterPattern, type ILogGroup } from 'aws-cdk-lib/aws-logs'

/** Counts matching log lines as the metric `Chatter/<stage>` `name`, summed over 5 minutes. */
export function countLines(
  scope: Construct,
  id: string,
  stage: string,
  name: string,
  logGroup: ILogGroup,
  filterPattern: IFilterPattern
): cloudwatch.Metric {
  const filter = new MetricFilter(scope, id, {
    logGroup,
    filterPattern,
    metricNamespace: `Chatter/${stage}`,
    metricName: name,
  })
  return filter.metric({ period: Duration.minutes(5), statistic: 'Sum' })
}

/** Counts with no alarm, to look at in CloudWatch. */
export function addUsageMetrics(
  scope: Construct,
  stage: string,
  accessLogs: ILogGroup,
  functionLogs: ILogGroup[]
): void {
  const request = (route: string, status: string) =>
    FilterPattern.all(
      FilterPattern.stringValue('$.route', '=', route),
      FilterPattern.stringValue('$.status', '=', status)
    )

  countLines(scope, 'SuccessfulLoginFilter', stage, 'SuccessfulLogins', accessLogs, request('POST /auth/login', '200'))
  countLines(scope, 'FailedLoginFilter', stage, 'FailedLogins', accessLogs, request('POST /auth/login', '401'))
  countLines(scope, 'RegistrationFilter', stage, 'Registrations', accessLogs, request('POST /auth/register', '201'))

  // Lambda's REPORT line has "Init Duration" only when the call started a new instance.
  functionLogs.forEach((logGroup, i) => {
    countLines(scope, `ColdStartFilter${i}`, stage, 'ColdStarts', logGroup, FilterPattern.literal('"Init Duration"'))
  })
}
