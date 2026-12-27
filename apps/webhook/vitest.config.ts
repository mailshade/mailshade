import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Keep this backend package independent from the extension's root PostCSS
  // config. The isolated CI job installs only apps/webhook dependencies, so
  // walking up to ../../postcss.config.js would try to load Tailwind here.
  css: {
    postcss: {
      plugins: [],
    },
  },
  test: {
    globals: false,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 10_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/__tests__/**', 'src/server.ts'],
      thresholds: {
        lines: 90,
        functions: 80,
        statements: 90,
        branches: 75,
      },
    },
  },
});
