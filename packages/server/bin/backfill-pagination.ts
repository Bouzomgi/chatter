// One-off backfill for the pagination indexes (see src/scripts/backfillPagination.ts).
// Prints what it would change; add --apply to write it. Usage:
//   tsx bin/backfill-pagination.ts <stack-name> <outputs.json> [--apply]
// where outputs.json is the stack's outputs, either the `cdk deploy --outputs-file`
// file or the result of:
//   aws cloudformation describe-stacks --stack-name <stack-name> --query 'Stacks[0].Outputs'
import { readFileSync } from 'node:fs'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { backfillPagination } from '../src/scripts/backfillPagination.js'

const [stack, outputsFile, flag] = process.argv.slice(2)
if (!stack || !outputsFile || (flag !== undefined && flag !== '--apply')) {
  console.error('usage: backfill-pagination <stack-name> <outputs.json> [--apply]')
  process.exit(2)
}
if (!/^ChatterStack(-.+)?$/.test(stack)) {
  console.error(`"${stack}" is not a Chatter stack.`)
  process.exit(2)
}

const parsed = JSON.parse(readFileSync(outputsFile, 'utf8')) as
  Record<string, Record<string, string>> | { OutputKey: string; OutputValue: string }[]
const outputs: Record<string, string> = Array.isArray(parsed)
  ? Object.fromEntries(parsed.map((o) => [o.OutputKey, o.OutputValue]))
  : parsed[stack]
if (!outputs) throw new Error(`${outputsFile} has no outputs for ${stack}`)
const table = (output: string): string => {
  const name = outputs[output]
  if (!name) throw new Error(`${stack} has no ${output} output`)
  return name
}

const apply = flag === '--apply'
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}))
const r = await backfillPagination(
  ddb,
  {
    users: table('UsersTableName'),
    participants: table('ParticipantsTableName'),
    conversations: table('ConversationsTableName'),
    messages: table('MessagesTableName'),
  },
  { dryRun: !apply }
)
console.log(
  `${apply ? 'Updated' : 'Would update'} ${r.users} users and ${r.participantRows} participant rows ` +
    `(${r.withMessages} with a latest message) in ${stack}.`
)
if (!apply) console.log('Dry run: nothing was written. Re-run with --apply.')
