import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb'
import { ddb } from './dynamo.js'

const MAX_ATTEMPTS = 5
const BASE_DELAY_MS = 25

// DynamoDB cancels a transaction that touches an item another one is writing,
// and the SDK doesn't retry that. Counters that many requests share make it
// likely, so try again, with jitter so the same requests don't collide again.
export async function transactWrite(input: TransactWriteCommandInput): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await ddb.send(new TransactWriteCommand(input))
      return
    } catch (err) {
      if (attempt === MAX_ATTEMPTS || !isOnlyConflict(err)) throw err
      await new Promise((resolve) => setTimeout(resolve, Math.random() * BASE_DELAY_MS * 2 ** attempt))
    }
  }
}

// A failed condition would fail again, so that isn't retried.
function isOnlyConflict(err: unknown): boolean {
  if (!(err instanceof TransactionCanceledException)) return false
  const codes = err.CancellationReasons?.map((r) => r.Code) ?? []
  return codes.includes('TransactionConflict') && !codes.includes('ConditionalCheckFailed')
}
