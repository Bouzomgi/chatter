import tseslint from 'typescript-eslint'

// Shared by server, shared and e2e; the client has its own config (React hooks rules).
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      // Generated output: CDK templates and bundled Lambda code, Playwright reports.
      '**/cdk.out/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/playwright-report/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // A leading underscore means "intentionally unused", e.g.
      // `const { passwordHash: _passwordHash, ...rest } = user`.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },
)
