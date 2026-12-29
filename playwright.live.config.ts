import { defineConfig } from '@playwright/test'

// OPT-IN live end-to-end test with a real Chess.com account and the real Claude Code coach.
export default defineConfig({
  testDir: 'tests/live-e2e',
  timeout: 900_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results-live'
})
