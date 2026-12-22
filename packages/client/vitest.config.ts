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
      // `all` makes files no test imports show up as 0% instead of vanishing.
      all: true,
      include: ['src/**'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test-setup.ts', 'src/**/*.d.ts', 'src/main.tsx', 'src/vite-env.d.ts'],
      // A floor just under where we are, so coverage can't quietly slide; not
      // a target to chase. Global, not per file. Functions is lower because it
      // is the noisiest metric (small callbacks, plus App.tsx and avatars.ts,
      // which E2E and a constant list cover).
      thresholds: { statements: 90, lines: 90, branches: 90, functions: 80 },
    },
  },
});
