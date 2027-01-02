import { expect, test } from '@playwright/test'
import { screens } from './screen-fixtures.js'

for (const screen of screens) {
  for (const { name, ready, action } of screen.states ?? []) {
    test(`${screen.id} — ${name}`, async ({ page }, testInfo) => {
      await page.goto(`${screen.path}#${name}`)
      await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
      if (action) await action(page)
      await expect(page.locator(ready).first()).toBeVisible()

      await page.screenshot({
        path: `screenshots/${screen.id}-${testInfo.project.name}-${name}.png`,
        fullPage: false,
        animations: 'disabled'
      })
    })
  }
}
