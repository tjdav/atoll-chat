import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

import { clickRail, ensureOwnerSession } from './helpers.js'

const audit = async (page, name) => {
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, `${name}:\n${violations.join('\n')}`).toEqual([])
}

test('admin surface has no axe violations @admin @a11y @responsive', async ({ page }) => {
  await ensureOwnerSession(page)

  await clickRail(page, 'core.admin')
  await expect(page.locator('admin-list')).toBeVisible()
  // The rows' accessible names come from the hydrated ui-list-item labels.
  await expect(page.locator('admin-list [data-section="config"]')).toContainText('Instance Config')
  await audit(page, 'admin list')

  await page.locator('admin-list [data-section="invites"]').click()
  await expect(page.locator('admin-detail')).toBeVisible()
  await audit(page, 'admin detail')
  await page.locator('[data-action="create-admin-invite"]').click()
  const createdInvite = page.locator('admin-detail [data-testid="admin-created-invite"]')
  await expect(createdInvite).toBeVisible()
  await audit(page, 'admin invite row')
  await createdInvite.getByRole('button', { name: 'Revoke' }).click()
  await audit(page, 'admin invite revoke confirmation')
  await createdInvite.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(createdInvite).toHaveCount(0)
})
