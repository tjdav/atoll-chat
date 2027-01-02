import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@playwright/test'

const REVIEW = process.env.ICON_FIXTURE_REVIEW === '1'
const THEMES = ['default', 'ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom', 'plain']
const MODES = ['light', 'dark']
const OUTPUT_DIR = join('test-results', 'icon-fixture-review')

for (const theme of THEMES) {
  for (const mode of MODES) {
    test(`icon fixture review — ${theme} ${mode}`, async ({ page }, testInfo) => {
      test.skip(!REVIEW, 'Set ICON_FIXTURE_REVIEW=1 to generate review screenshots')
      test.skip(testInfo.project.name !== 'desktop', 'Review screenshots are captured at desktop size')
      test.setTimeout(120_000)
      await mkdir(OUTPUT_DIR, { recursive: true })
      await page.goto(`/icon-fixture/?theme=${theme}&mode=${mode}`)
      await page.waitForFunction(() => {
        const icons = [...document.querySelectorAll('[data-fixture-root] ui-icon[data-fixture-icon]')]
        return icons.length > 0 && icons.every((icon) => icon.querySelector('svg.solar'))
      }, { timeout: 30_000 })
      await page.addStyleTag({ content: '.fixture-toolbar { position: static; } .fixture-sections { display: none !important; }' })
      await page.screenshot({
        path: join(OUTPUT_DIR, `${theme}-${mode}.png`),
        fullPage: true,
        animations: 'disabled'
      })
    })
  }
}
