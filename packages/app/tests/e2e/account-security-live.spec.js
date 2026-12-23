import { expect, test } from '@playwright/test'
import { BASE_URL, ensureOwnerSession, pageAuth, registerUser, waitForAppShell } from './helpers.js'

test('recovery codes regenerate from the account settings @security @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')

  await page.locator('[data-action="open-recovery"]').click()
  const dialog = page.getByRole('dialog', { name: 'Regenerate recovery codes' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Generate new codes' }).click()
  await expect(page.locator('settings-recovery-modal .code-grid li')).toHaveCount(8, { timeout: 15_000 })
  await page.getByRole('button', { name: 'Done' }).click()
})

test('a throwaway account deletes itself from the account settings @security @slow', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await ensureOwnerSession(page)
  const headers = { ...(await pageAuth(page)), 'content-type': 'application/json' }
  const invite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ max_uses: 1 })
  })).json()

  const context = await browser.newContext()
  const throwaway = await context.newPage()
  const username = `e2e-delete-${Date.now()}`
  const password = 'correct horse battery staple'
  try {
    await registerUser(throwaway, username, password, invite.code)
    // Registration ends on the recovery-codes page; the session already works.
    await throwaway.goto('/app/')
    await waitForAppShell(throwaway)

    await throwaway.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
    await throwaway.locator('[data-action="open-delete-account"]').click()
    const dialog = throwaway.getByRole('dialog', { name: 'Delete account' })
    await expect(dialog).toBeVisible()
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' })
    await expect(confirm).toBeDisabled()
    await dialog.locator('input[name="confirmWord"]').fill('DELETE')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    // The local database and session are wiped, then the account state page.
    await throwaway.waitForURL(/\/account\/\?state=deleted/, { timeout: 30_000 })
    await expect(throwaway.getByRole('heading', { name: 'Account deleted' })).toBeVisible({ timeout: 15_000 })
  } finally {
    await context.close()
  }
})
