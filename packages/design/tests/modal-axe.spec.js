import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const pages = [
  '4-5-1-create-room',
  '4-11-5-modal-confirm',
  '4-11-5-modal-form',
  '4-11-5-modal-list',
  '4-11-5-modal-info',
  '4-11-5-modal-interrupt',
  '4-11-5-modal-picker',
  '4-11-5-modal-custom',
  '4-11-5-modal-nested',
  '4-11-5-modal-drawer'
]

for (const path of pages) {
  test(`${path} has no axe violations`, async ({ page }) => {
    await page.goto(`/${path}/`)
    await expect(page.locator('ui-modal [role="dialog"]')).toBeVisible()

    const results = await new AxeBuilder({ page }).analyze()
    const violations = results.violations.map(
      (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
    )
    expect(violations, violations.join('\n')).toEqual([])
  })
}


test('4-11-5-modal-subpage has no axe violations', async ({ page }) => {
  await page.goto('/4-11-5-modal-subpage/')
  await expect(page.getByRole('region', { name: 'Linked devices' })).toBeVisible()
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, violations.join('\n')).toEqual([])
})
