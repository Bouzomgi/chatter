// Deletes the E2E test accounts (and their conversations/messages) from a
// NON-PROD stack. Usage:
//   tsx bin/cleanup-e2e.ts <stack-name> <cdk-outputs.json> [--dry-run]
// where cdk-outputs.json is the file `cdk deploy --outputs-file` writes (the
// deploy workflow already produces it): { "<stack>": { "<Output>": "<value>" } }.
import { readFileSync } from 'node:fs'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { cleanupE2eUsers, type Tables } from '../src/scripts/cleanupE2eUsers.js'

const [stack, outputsFile, flag] = process.argv.slice(2)
if (!stack || !outputsFile) {
  console.error('usage: cleanup-e2e <stack-name> <cdk-outputs.json> [--dry-run]')
  process.exit(2)
}
// prod's stack is exactly "ChatterStack"; every other stage is "ChatterStack-<stage>".
if (!/^ChatterStack-.+/.test(stack)) {
  console.error(`Refusing to touch "${stack}": only non-prod stacks (ChatterStack-<stage>) are allowed.`)
  process.exit(2)
}

const outputs = (JSON.parse(readFileSync(outputsFile, 'utf8')) as Record<string, Record<string, string>>)[stack]
if (!outputs) throw new Error(`${outputsFile} has no outputs for ${stack}`)
const table = (output: string): string => {
  const name = outputs[output]
  if (!name) throw new Error(`${stack} has no ${output} output (deploy the stack first)`)
  return name
}
const tables: Tables = {
  users: table('UsersTableName'),
  usersByEmail: table('UsersByEmailTableName'),
  usersByUsername: table('UsersByUsernameTableName'),
  participants: table('ParticipantsTableName'),
  conversations: table('ConversationsTableName'),
  conversationsByKey: table('ConversationsByKeyTableName'),
  messages: table('MessagesTableName'),
}

const dryRun = flag === '--dry-run'
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}))
const r = await cleanupE2eUsers(ddb, tables, { dryRun })
console.log(
  `${dryRun ? 'Would delete' : 'Deleted'} ${r.users} E2E users, ${r.conversations} conversations and ${r.messages} messages from ${stack}.`,
)
if (r.skippedUsers.length > 0) console.log(`Left alone (a real account shares a conversation): ${r.skippedUsers.join(', ')}`)
