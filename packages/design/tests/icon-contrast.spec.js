import { expect, test } from '@playwright/test'
import { auditIconContrast } from '../../app/tests/helpers/icon-contrast.js'
import { screens } from './screen-fixtures.js'

for (const screen of screens) {
  for (const { name, action } of screen.states ?? []) {
    test(`icon contrast ${screen.id} — ${name} @a11y`, async ({ page }) => {
      await page.goto(`${screen.path}#${name}`)
      await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
      if (action) await action(page)
      await page.waitForTimeout(100)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value
          document.documentElement.style.colorScheme = value
        }, theme)
        await page.waitForTimeout(80)
        const failures = await auditIconContrast(page)
        expect(failures, `${screen.id} — ${name} [${theme}]:\n${JSON.stringify(failures, null, 2)}`).toEqual([])
      }
    })
  }
}
