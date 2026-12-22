import tseslint from 'typescript-eslint'

// Shared by server, shared and e2e. The client has its own config (React
// hooks rules), and each package runs its own lint script, so this is picked
// up from inside those packages.
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      // Generated output, never hand-written: CDK's synthesized templates and
      // bundled Lambda code (thousands of "errors" if linted), and Playwright's
      // reports and traces.
      '**/cdk.out/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/playwright-report/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // A leading underscore means "intentionally unused", e.g. dropping a
      // field with `const { passwordHash: _passwordHash, ...rest } = user`.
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
