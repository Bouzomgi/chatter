import { RemovalPolicy } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs'

/** A log group that expires its entries. The ones AWS creates by itself keep them forever. */
export function expiringLogGroup(scope: Construct, id: string): LogGroup {
  return new LogGroup(scope, id, { retention: RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY })
}
