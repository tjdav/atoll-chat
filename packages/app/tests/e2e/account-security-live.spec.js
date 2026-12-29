import { expect, test } from '@playwright/test'
import { BASE_URL, OWNER_USER, ensureOwnerSession, loginUser, pageAuth, readSessionToken, registerUser, waitForAppShell } from './helpers.js'

test('recovery codes regenerate from the account settings @security @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')

  await page.locator('[data-action="open-recovery"]').click()
  const recovery = page.getByRole('region', { name: 'Regenerate recovery codes' })
  await expect(recovery).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Regenerate recovery codes' })).toHaveCount(0)
  await recovery.getByRole('button', { name: 'Generate new codes' }).click()
  await expect(page.locator('settings-recovery-modal .code-grid li')).toHaveCount(8, { timeout: 15_000 })
  await expect(page.locator('settings-recovery-modal .code-grid li ui-copy-field input').first()).toHaveValue(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/)
  await recovery.getByRole('button', { name: 'Done' }).click()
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

test('changing the password rotates the identity, revokes the session and switches login credentials @security @slow', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await ensureOwnerSession(page)
  const headers = { ...(await pageAuth(page)), 'content-type': 'application/json' }
  const invite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ max_uses: 1 })
  })).json()

  const context = await browser.newContext()
  const account = await context.newPage()
  const username = `e2e-passwd-${Date.now()}`
  const oldPassword = 'correct horse battery staple'
  const newPassword = 'new correct horse battery staple'
  try {
    await registerUser(account, username, oldPassword, invite.code)
    await account.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
    await expect(account.locator('settings-detail-view')).toBeVisible({ timeout: 15_000 })
    await expect(account.locator('[data-action="open-password"]')).toBeVisible({ timeout: 15_000 })

    await account.locator('[data-action="open-password"]').click()
    await expect(account.getByRole('region', { name: 'Change password' })).toBeVisible()
    await account.locator('input[name="newPassword"]').fill(newPassword)
    await account.locator('input[name="confirmPassword"]').fill(newPassword)
    await account.getByRole('button', { name: 'Update password' }).click()

    // The client clears derived keys and signs out; all sessions are revoked.
    await account.waitForURL((url) => url.pathname === '/', { timeout: 30_000 })
    await account.locator('[data-auth-ready="true"]').waitFor({ timeout: 15_000 })

    // The old password no longer authenticates.
    await account.locator('input[name="username"]').fill(username)
    await account.locator('input[name="password"]').fill(oldPassword)
    await account.locator('button[type="submit"]').click()
    await expect(account.getByRole('alert')).toContainText('Invalid username or password', { timeout: 15_000 })
    await expect(account).toHaveURL('/')

    // The new password logs in and reaches the app shell.
    await loginUser(account, username, newPassword)
    await waitForAppShell(account)
  } finally {
    await context.close()
  }
})

test('blocked users persist in local SQLite across reload and can be unblocked @security @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const blockedUrl = '/app/?rail=core.settings&list=settings&detail=settings-section&id=blocked'

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=privacy')
  await expect(page.locator('settings-detail-view')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-action="open-blocked"]').click()
  await expect(page.getByRole('region', { name: 'Blocked users' })).toBeVisible()
  const dialog = page.getByRole('region', { name: 'Blocked users' })
  await expect(dialog.locator('util-empty-state')).toBeVisible()

  await dialog.locator('input[name="blockUser"]').fill('spammer-42')
  await dialog.locator('button[type="submit"]').click()
  await expect(dialog.locator('[data-unblock-id="spammer-42"]')).toBeVisible()

  // Closing the nested view returns to Privacy, not Account.
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(page).toHaveURL(/id=privacy/)

  // The block survives a full reload.
  await page.goto(blockedUrl)
  await expect(page.locator('settings-blocked-modal [data-unblock-id="spammer-42"]')).toBeVisible({ timeout: 15_000 })

  await page.locator('settings-blocked-modal [data-unblock-id="spammer-42"]').click()
  await expect(page.locator('settings-blocked-modal util-empty-state')).toBeVisible()
  await page.reload()
  await expect(page.locator('settings-blocked-modal util-empty-state')).toBeVisible({ timeout: 15_000 })
})

test('revoking another device deletes its sessions from the server and the devices modal updates @security @slow', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await ensureOwnerSession(page)
  const otherContext = await browser.newContext()
  const otherPage = await otherContext.newPage()
  try {
    await loginUser(otherPage, OWNER_USER.username, OWNER_USER.password)
    await waitForAppShell(otherPage)
    const otherToken = await readSessionToken(otherPage)
    expect(otherToken).toBeTruthy()
    const otherDeviceId = await otherPage.evaluate(() => localStorage.getItem('atoll_device_id'))
    expect(otherDeviceId).toBeTruthy()

    await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
    await expect(page.locator('settings-detail-view')).toBeVisible({ timeout: 15_000 })
    await page.locator('[data-action="open-devices"]').click()
    const dialog = page.getByRole('region', { name: 'Linked devices' })
    await expect(dialog).toBeVisible()

    const currentRow = dialog.locator('.c-modal-list__row', { hasText: 'This device' })
    await expect(currentRow).toHaveCount(1, { timeout: 15_000 })
    await expect(currentRow.locator('button')).toBeHidden()
    const otherRow = dialog.locator('.c-modal-list__row', { hasText: otherDeviceId.slice(0, 12) })
    await expect(otherRow).toHaveCount(1)
    await expect(otherRow.locator('button')).toBeVisible()

    await otherRow.locator('button').click()
    await expect(otherRow).toHaveCount(0, { timeout: 15_000 })
    await expect(currentRow).toHaveCount(1)

    // The revoked device's session is no longer accepted by the server.
    await expect.poll(async () => {
      const res = await fetch(`${BASE_URL}/api/v1/users/me`, {
        headers: await pageAuth(otherPage)
      })
      return res.status
    }, { timeout: 10_000 }).toBe(401)
  } finally {
    await otherContext.close()
  }
})

test('emergency wipe rejects a wrong confirmation and then clears local state back to the auth gate @security @slow', async ({ page }) => {
  test.setTimeout(120_000)
  await ensureOwnerSession(page)
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=privacy')
  await expect(page.locator('settings-detail-view')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-action="open-wipe"]').click()
  const wipe = page.locator('modal-emergency-wipe')
  await expect(wipe).toBeVisible()

  await wipe.locator('[data-testid="confirm"]').fill('NOPE')
  await wipe.locator('[data-testid="save"]').click()
  await expect(wipe.locator('[data-testid="error"]')).toContainText('Type WIPE')
  await expect(page).toHaveURL(/\/app\//)

  await wipe.locator('[data-testid="confirm"]').fill('WIPE')
  await wipe.locator('[data-testid="save"]').click()
  await page.waitForURL((url) => url.pathname === '/', { timeout: 30_000 })
  await expect(page.locator('[data-auth-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  const leftover = await page.evaluate(() => ({
    token: localStorage.getItem('atoll_session_token'),
    deviceId: localStorage.getItem('atoll_device_id'),
    pending: Object.keys(sessionStorage).filter((key) => key.startsWith('atoll'))
  }))
  expect(leftover).toEqual({ token: null, deviceId: null, pending: [] })

  // The wiped session stays signed out across reload.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL((url) => url.pathname === '/')
})

