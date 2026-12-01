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
  await expect(page.locator('chat-conversation-list')).toBeAttached()
  await expect(page.locator('chat-detail-view')).toBeAttached()
  await expect(page.locator('chat-message-thread')).toBeAttached()
  await expect(page.locator('chat-composer')).toBeAttached()
  await expect(page.locator('slot-host[name="chat.roomBanner"]')).toBeAttached()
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
  await expect(page.locator('chat-conversation-list')).toBeAttached()
})

for (const [path, tag] of authPages) {
  test(`${path} renders ${tag}`, async ({ page }) => {
    await page.goto(`/${path.replace(/\/$/, '')}/`)
    await expect(page.locator(tag)).toBeVisible()
  })
}
