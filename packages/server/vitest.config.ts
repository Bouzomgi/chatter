import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The first infra test synthesizes the whole CDK stack: ~7s on a loaded CI
    // runner, over Vitest's 5s default.
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      // Only src/ is measured (the CDK stack in lib/ is covered by template
      // assertions); `include` makes untested files show as 0% instead of vanishing.
      include: ['src/**'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
      // A global floor just under the current level, not a target.
      thresholds: { statements: 90, lines: 90, branches: 85, functions: 90 },
    },
    env: {
      JWT_SECRET: 'test-secret-do-not-use-in-real-life-0123456789',
      USERS_TABLE: 'UsersTableTest',
      USERS_BY_EMAIL_TABLE: 'UsersByEmailTableTest',
      USERS_BY_USERNAME_TABLE: 'UsersByUsernameTableTest',
      LOGIN_ATTEMPTS_TABLE: 'LoginAttemptsTableTest',
      MESSAGE_COUNTS_TABLE: 'MessageCountsTableTest',
      SIGNUP_COUNTS_TABLE: 'SignupCountsTableTest',
      SIGNUPS_PER_DAY: '50',
      PARTICIPANTS_TABLE: 'ParticipantsTableTest',
      MESSAGES_TABLE: 'MessagesTableTest',
      CONNECTIONS_TABLE: 'ConnectionsTableTest',
      CONNECTION_USERS_TABLE: 'ConnectionUsersTableTest',
      USER_CONNECTIONS_TABLE: 'UserConnectionsTableTest',
      CONVERSATIONS_TABLE: 'ConversationsTableTest',
      CONVERSATIONS_BY_KEY_TABLE: 'ConversationsByKeyTableTest',
      CONVERSATION_COUNTS_TABLE: 'ConversationCountsTableTest',
    },
  },
})
