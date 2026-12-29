import { defineConfig } from '@playwright/test'

// Smoke test of the INSTALLED app. Run `npm run package` first, then `npm run e2e:packaged`.
export default defineConfig({
  testDir: 'tests/e2e-packaged',
  timeout: 300_000,
  expect: { timeout: 20_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: 'test-results-packaged'
})
