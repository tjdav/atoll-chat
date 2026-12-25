import { defineConfig } from '@playwright/test'

// Full reference-device matrix (Atoll Design Spec §9.6). Runs in the nightly /
// pre-release gate; the default playwright.config.js keeps the fast core tiers.
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results-reference',
  fullyParallel: true,
  workers: 2,
  retries: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    reducedMotion: 'reduce',
    screenshot: 'off'
  },
  projects: [
    { name: 'mobile-portrait', use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true } },
    { name: 'mobile-landscape', use: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 1, hasTouch: true } },
    { name: 'tablet-portrait', use: { viewport: { width: 834, height: 1112 }, hasTouch: true } },
    { name: 'tablet-landscape', use: { viewport: { width: 1112, height: 834 }, hasTouch: true } },
    { name: 'desktop-1280', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'desktop-1920', use: { viewport: { width: 1920, height: 1080 } } },
    { name: 'dark-mobile', use: { viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' } },
    { name: 'dark-desktop', use: { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' } }
  ],
  webServer: {
    command: 'python3 -m http.server 4173 --directory dist',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
})
