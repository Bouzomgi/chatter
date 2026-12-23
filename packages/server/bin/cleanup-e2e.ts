// Deletes the E2E test accounts (and their conversations/messages) from a
// NON-PROD stack. Usage:
//   tsx bin/cleanup-e2e.ts <stack-name> <tables.json> [--dry-run]
// where tables.json is `aws cloudformation list-stack-resources` output reduced
// to [[logicalId, physicalName], ...] for the stack's DynamoDB tables (the
// deploy workflow produces it).
import { readFileSync } from 'node:fs'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { cleanupE2eUsers, type Tables } from '../src/scripts/cleanupE2eUsers.js'

const [stack, tablesFile, flag] = process.argv.slice(2)
if (!stack || !tablesFile) {
  console.error('usage: cleanup-e2e <stack-name> <tables.json> [--dry-run]')
  process.exit(2)
}
// prod's stack is exactly "ChatterStack"; every other stage is "ChatterStack-<stage>".
if (!/^ChatterStack-.+/.test(stack)) {
  console.error(`Refusing to touch "${stack}": only non-prod stacks (ChatterStack-<stage>) are allowed.`)
  process.exit(2)
}

const resources = JSON.parse(readFileSync(tablesFile, 'utf8')) as [string, string][]
// Logical IDs are the construct name plus a hash, e.g. UsersTable0A1B2C3D.
const table = (name: string): string => {
  const matches = resources.filter(([logical]) => new RegExp(`^${name}[0-9A-F]{8}$`).test(logical))
  if (matches.length !== 1) throw new Error(`expected exactly one ${name} table in ${stack}, found ${matches.length}`)
  return matches[0][1]
}
const tables: Tables = {
  users: table('UsersTable'),
  usersByEmail: table('UsersByEmailTable'),
  usersByUsername: table('UsersByUsernameTable'),
  participants: table('ParticipantsTable'),
  conversations: table('ConversationsTable'),
  conversationsByKey: table('ConversationsByKeyTable'),
  messages: table('MessagesTable'),
}

const dryRun = flag === '--dry-run'
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}))
const r = await cleanupE2eUsers(ddb, tables, { dryRun })
console.log(
  `${dryRun ? 'Would delete' : 'Deleted'} ${r.users} E2E users, ${r.conversations} conversations and ${r.messages} messages from ${stack}.`,
)
if (r.skippedUsers.length > 0) console.log(`Left alone (a real account shares a conversation): ${r.skippedUsers.join(', ')}`)
