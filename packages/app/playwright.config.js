import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.js',
  testIgnore: ['e2e/**'],
  outputDir: './test-results',
  workers: 2,
  retries: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4174',
    reducedMotion: 'reduce',
    permissions: ['microphone'],
    // A fake microphone lets voice-message tests record in headless Chromium.
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    }
  },
  // Untagged tests only run once (desktop); @responsive tests run on every
  // viewport. See docs/plan/e2e-coverage-matrix.md.
  projects: [
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, hasTouch: true }, grep: /@responsive/ },
    { name: 'tablet', use: { viewport: { width: 1024, height: 768 } }, grep: /@responsive/ },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } }
  ],
  webServer: {
    command: 'python3 -m http.server 4174 --directory dist',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
})
