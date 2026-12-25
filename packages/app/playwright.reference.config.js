import { defineConfig } from '@playwright/test'

// Reference-device matrix for Atoll design verification (nightly/pre-release).
export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.js',
  testIgnore: ['e2e/**'],
  outputDir: './test-results-reference',
  workers: 2,
  retries: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4174',
    reducedMotion: 'reduce',
    permissions: ['microphone'],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    }
  },
  projects: [
    { name: 'mobile-portrait', use: { viewport: { width: 390, height: 844 }, hasTouch: true }, grep: /@responsive/ },
    { name: 'mobile-landscape', use: { viewport: { width: 844, height: 390 }, hasTouch: true }, grep: /@responsive/ },
    { name: 'tablet-portrait', use: { viewport: { width: 834, height: 1112 }, hasTouch: true }, grep: /@responsive/ },
    { name: 'tablet-landscape', use: { viewport: { width: 1112, height: 834 }, hasTouch: true }, grep: /@responsive/ },
    { name: 'desktop-1280', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'desktop-1920', use: { viewport: { width: 1920, height: 1080 } } },
    { name: 'dark-mobile', use: { viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' }, grep: /@responsive/ },
    { name: 'dark-desktop', use: { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' } }
  ],
  webServer: {
    command: 'python3 -m http.server 4174 --directory dist',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
})
