import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/web/src/**/*.test.ts'],
    coverage: {
      reporter: ['text', 'html'],
      include: ['packages/*/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}'],
      // Regression floors, kept a little below current values. Raise them as coverage grows.
      thresholds: { 'packages/*/src/**': { lines: 85, branches: 70 }, 'apps/web/src/**': { lines: 55, branches: 40 } },
      exclude: [
        '**/*.test.ts',
        '**/*.d.ts',
        '**/*.protocol.ts',
        'apps/web/src/hooks/hook-test-utils.ts',
        'apps/web/src/main.tsx',
        'apps/web/src/workers/export-smoke.ts',
      ],
    },
  },
});
