import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.js',
  globalTeardown: './tests/e2e/global-teardown.js',
  outputDir: './test-results-e2e',
  workers: 1,
  // Same policy as the app suite: one retry absorbs the known flakes while
  // a real failure still fails. Traces keep the first attempt inspectable.
  retries: 1,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: process.env.ATOLL_E2E_BASE_URL ?? 'http://127.0.0.1:8080',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [{ name: 'web', use: { viewport: { width: 1280, height: 800 } } }]
})
