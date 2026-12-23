import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
    env: { TZ: 'UTC' },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      // `include` makes untested files show as 0% instead of vanishing.
      include: ['src/**'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test-setup.ts', 'src/**/*.d.ts', 'src/main.tsx', 'src/vite-env.d.ts'],
      // A global floor just under the current level, not a target. Functions is
      // lower: the noisiest metric (small callbacks, App.tsx, avatars.ts).
      thresholds: { statements: 85, lines: 90, branches: 80, functions: 80 },
    },
  },
});
