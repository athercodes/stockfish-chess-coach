import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

// OPT-IN: runs tests that talk to the REAL Claude Code (uses a little of your Claude plan).
// Run with `npm run test:live`. The normal `npm test` never includes these.
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  test: {
    globalSetup: ['tests/global-setup.ts'],
    include: ['tests/live/**/*.test.ts'],
    environment: 'node',
    testTimeout: 360_000,
    hookTimeout: 3_600_000,
    env: { CHESS_COACH_LIVE: '1' }
  }
})
