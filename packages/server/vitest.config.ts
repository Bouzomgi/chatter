import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The infra tests synthesize the whole CDK stack, and the first one in
    // the file pays the cold-start cost: ~7s on a CI runner with coverage on
    // and the client tests running alongside, over Vitest's 5s default.
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      // With `include` set, files no test imports show up as 0% instead of
      // vanishing (this replaced the old `all: true` option in Vitest 4).
      // Only src/ is measured: the CDK stack in lib/ is checked by template
      // assertions (src/infra), which line coverage doesn't describe well.
      include: ['src/**'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
      // A floor just under where we are, so coverage can't quietly slide; not
      // a target to chase. Global, not per file. Branches re-baselined for
      // Vitest 4, whose V8 coverage maps back to source more strictly and reads
      // lower for the same tests (was 90, measured ~92.5 under Vitest 2).
      thresholds: { statements: 90, lines: 90, branches: 85, functions: 90 },
    },
    env: {
      JWT_SECRET: 'test-secret-do-not-use-in-real-life-0123456789',
      USERS_TABLE: 'UsersTableTest',
      USERS_BY_EMAIL_TABLE: 'UsersByEmailTableTest',
      USERS_BY_USERNAME_TABLE: 'UsersByUsernameTableTest',
      PARTICIPANTS_TABLE: 'ParticipantsTableTest',
      MESSAGES_TABLE: 'MessagesTableTest',
      CONNECTIONS_TABLE: 'ConnectionsTableTest',
      CONNECTION_USERS_TABLE: 'ConnectionUsersTableTest',
      USER_CONNECTIONS_TABLE: 'UserConnectionsTableTest',
      CONVERSATIONS_TABLE: 'ConversationsTableTest',
      CONVERSATIONS_BY_KEY_TABLE: 'ConversationsByKeyTableTest',
    },
  },
})
