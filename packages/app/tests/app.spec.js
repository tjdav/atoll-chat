import { expect, test } from '@playwright/test'

test('auth gate renders the real auth controller', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('app-auth')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
})

const authPages = [
  ['register/', 'app-auth'],
  ['recover/', 'app-auth'],
  ['username-save/', 'auth-username-save'],
  ['recovery-codes/', 'auth-recovery-codes'],
  ['account/', 'auth-account-state'],
  ['app/', 'rail-host']
]

test('app shell renders rail-host and surface-host with core.chat active by default', async ({ page }) => {
  await page.goto('/app/')
  await expect(page.locator('rail-host')).toBeVisible()
  await expect(page.locator('surface-host')).toBeVisible()

  // Rail items render from registry (core.admin hidden for non-admin users)
  await expect(page.locator('[data-rail-id="core.chat"]')).toBeVisible()
  await expect(page.locator('[data-rail-id="core.media"]')).toBeVisible()
  await expect(page.locator('[data-rail-id="core.documents"]')).toBeVisible()
  await expect(page.locator('[data-rail-id="core.settings"]')).toBeVisible()
  await expect(page.locator('[data-rail-id="core.admin"]')).toHaveCount(0)

  // Default core.chat surfaces mount dynamically with slot-host
  await expect(page.locator('chat-room-list')).toBeAttached()
  await expect(page.locator('chat-detail-view')).toBeAttached()
  await expect(page.locator('chat-thread-view')).toBeAttached()
  await expect(page.locator('chat-composer-bar')).toBeAttached()
  await expect(page.locator('slot-host[name="chat.roomBanner"]')).toBeAttached()
})

test('core.chat supports room creation overlay, sending messages, slash palette /roll, and local message dismiss + bulk clear', async ({ page }) => {
  await page.goto('/app/')

  // 1. Create a room via the room-create overlay
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create')).toBeVisible()
  await page.locator('chat-room-create input').fill('Engineering')
  await page.locator('chat-room-create button[type="submit"]').click()

  await expect(page.locator('chat-room-list button', { hasText: 'Engineering' })).toBeVisible()
  await expect(page.locator('chat-thread-view h2')).toHaveText('Engineering')

  // 2. Send a normal message
  const composerInput = page.locator('chat-composer-bar input')
  await composerInput.fill('Hello extension chat!')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'Hello extension chat!' })).toBeVisible()

  // 3. Open slash palette and verify core + extension commands
  await composerInput.fill('/')
  await expect(page.locator('[data-command-name="help"]')).toBeVisible()
  await expect(page.locator('[data-command-name="roll"]')).toBeVisible()

  // 4. Execute /roll 2 and dismiss the resulting local message
  await composerInput.fill('/roll 2')
  await composerInput.press('Enter')
  const localMsg = page.locator('.chat-local-msg').first()
  await expect(localMsg).toContainText('Rolled 2 dice:')
  await localMsg.locator('[data-dismiss-local]').click()
  await expect(page.locator('.chat-local-msg')).toHaveCount(0)

  // 5. Execute /roll twice and bulk clear all local messages in the room
  await composerInput.fill('/roll')
  await composerInput.press('Enter')
  await composerInput.fill('/roll')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-local-msg')).toHaveCount(2)
  await page.locator('[data-action="clear-local"]').click()
  await expect(page.locator('.chat-local-msg')).toHaveCount(0)
})

test('rail navigation switches extension surfaces via canonical ?rail=&list=&detail= routes', async ({ page }) => {
  await page.goto('/app/')
  await page.locator('[data-rail-id="core.media"]').click()
  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.media')
  await expect(page.locator('curation-media-grid')).toBeVisible()
  expect(page.url()).toContain('rail=core.media')

  await page.locator('[data-rail-id="core.documents"]').click()
  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.documents')
  await expect(page.locator('curation-documents')).toBeVisible()
  expect(page.url()).toContain('rail=core.documents')
})

test('settings dispatch uses canonical query-param routes and shows live extension registry counts', async ({ page }) => {
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-shell')).toBeVisible()
  await expect(page.locator('settings-account')).toBeVisible()

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=privacy')
  await expect(page.locator('settings-privacy')).toBeVisible()

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=extensions')
  await expect(page.locator('settings-extensions')).toBeVisible()
  await expect(page.locator('[data-ext-stat="installed"]')).toHaveText('10')
  await expect(page.locator('[data-ext-stat="sessions"]')).toHaveText('1')
  await expect(page.locator('[data-ext-stat="commands"]')).toHaveText('1')
})

test('non-admin navigation to core.admin is guarded and redirects to core.chat', async ({ page }) => {
  await page.goto('/app/?rail=core.admin&list=admin&detail=admin-section')
  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.chat')
  await expect(page.locator('chat-room-list')).toBeAttached()
})

for (const [path, tag] of authPages) {
  test(`${path} renders ${tag}`, async ({ page }) => {
    await page.goto(`/${path.replace(/\/$/, '')}/`)
    await expect(page.locator(tag)).toBeVisible()
  })
}
