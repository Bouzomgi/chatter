import { Stack } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import { CfnBudget } from 'aws-cdk-lib/aws-budgets'
import * as iam from 'aws-cdk-lib/aws-iam'
import type { IFunction } from 'aws-cdk-lib/aws-lambda'
import * as sns from 'aws-cdk-lib/aws-sns'
import { LambdaSubscription } from 'aws-cdk-lib/aws-sns-subscriptions'

// The bill is normally $1-3 a month.
export const MONTHLY_BUDGET_USD = 10

/**
 * Posts to Discord when the account's spend for the month passes half the budget,
 * and again at all of it. AWS updates spend a few times a day, so this is a late
 * warning, not a cap.
 *
 * Its own topic: a policy added to the alarm topic would replace the default one.
 */
export function addBudget(scope: Construct, notifyFn: IFunction): void {
  const topic = new sns.Topic(scope, 'BudgetTopic')
  topic.addSubscription(new LambdaSubscription(notifyFn))
  topic.addToResourcePolicy(
    new iam.PolicyStatement({
      principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
      actions: ['sns:Publish'],
      resources: [topic.topicArn],
      conditions: { StringEquals: { 'aws:SourceAccount': Stack.of(scope).account } },
    })
  )

  new CfnBudget(scope, 'MonthlyBudget', {
    budget: {
      budgetType: 'COST',
      timeUnit: 'MONTHLY',
      budgetLimit: { amount: MONTHLY_BUDGET_USD, unit: 'USD' },
    },
    notificationsWithSubscribers: [50, 100].map((threshold) => ({
      notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold },
      subscribers: [{ subscriptionType: 'SNS', address: topic.topicArn }],
    })),
  })
}
