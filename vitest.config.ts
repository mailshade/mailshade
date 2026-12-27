import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const srcUrl = (p: string) => fileURLToPath(new URL(`./src/${p}`, import.meta.url));

export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'src/**/__tests__/**/*.{test,spec}.{ts,tsx}',
      'scripts/**/*.test.mjs',
      'scripts/**/*.{test,spec}.ts',
    ],
    clearMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts', 'src/**/__tests__/**', 'src/**/*.{test,spec}.{ts,tsx}'],
      // Honest whole-src baseline, including MV3/UI entrypoint glue that is
      // additionally exercised by Playwright (browser coverage is not merged
      // into V8's unit report). Keep these floors monotonic as tests grow.
      thresholds: {
        lines: 80,
        statements: 80,
        branches: 75,
        functions: 82,
      },
    },
  },
  resolve: {
    alias: {
      '@': srcUrl(''),
      '@core': srcUrl('core'),
      '@adapters': srcUrl('adapters'),
      '@ui': srcUrl('ui'),
      '@utils': srcUrl('utils'),
    },
  },
});
