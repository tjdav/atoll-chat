import { expect, test } from '@playwright/test'

test('hello world page renders the shared components', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Atoll Chat' })).toBeVisible()
  await expect(page.locator('ui-avatar')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
})
