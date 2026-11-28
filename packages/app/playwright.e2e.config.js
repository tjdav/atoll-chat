import { defineConfig } from '@playwright/test'

const live = Boolean(process.env.ATOLL_E2E_BASE_URL)

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: live ? './tests/e2e/global-setup.js' : undefined,
  globalTeardown: live ? './tests/e2e/global-teardown.js' : undefined,
  outputDir: './test-results-e2e',
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: process.env.ATOLL_E2E_BASE_URL ?? 'http://127.0.0.1:4174',
    reducedMotion: 'reduce'
  },
  projects: [{ name: 'web', use: { viewport: { width: 1280, height: 800 } } }],
  webServer: live ? undefined : {
    command: 'python3 -m http.server 4174 --directory dist',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
})
