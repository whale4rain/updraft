import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 20_000,
    include: ['packages/**/test/**/*.test.ts', 'apps/**/test/**/*.test.ts', 'apps/desktop/src/**/*.test.ts'],
  },
})
