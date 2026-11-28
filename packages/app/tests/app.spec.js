import { expect, test } from '@playwright/test'

test('auth gate renders the shared components', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Atoll Chat' })).toBeVisible()
  await expect(page.locator('ui-avatar')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
})

const authPages = [
  ['register/', 'auth-register'],
  ['username-save/', 'auth-username-save'],
  ['recovery-codes/', 'auth-recovery-codes'],
  ['recover/', 'auth-recover'],
  ['account/', 'auth-account-state'],
  ['app/', 'chat-app-shell']
]

test('app shell composes the chat core surfaces', async ({ page }) => {
  await page.goto('/app/')
  await expect(page.locator('chat-app-shell')).toBeVisible()
  await expect(page.locator('chat-conversation-list')).toBeAttached()
  await expect(page.locator('chat-message-thread')).toBeAttached()
  await expect(page.locator('chat-composer')).toBeAttached()
  await expect(page.locator('.messenger-layout')).toBeAttached()
})

test('curation views render through the outlet without new URLs', async ({ page }) => {
  await page.goto('/app/#media')
  await expect(page.locator('.curation-outlet[data-view="media"]')).toBeVisible()
  await expect(page.locator('curation-media-grid')).toBeVisible()

  await page.goto('/app/#documents')
  await expect(page.locator('.curation-outlet[data-view="documents"]')).toBeVisible()
  await expect(page.locator('curation-documents')).toBeVisible()
})

test('settings dispatch through the outlet without new URLs', async ({ page }) => {
  await page.goto('/app/#account')
  await expect(page.locator('.settings-outlet[data-view="account"]')).toBeVisible()
  await expect(page.locator('settings-account')).toBeVisible()
  await expect(page.locator('setting-field')).toHaveCount(0)

  await page.goto('/app/#privacy')
  await expect(page.locator('.settings-outlet[data-view="privacy"]')).toBeVisible()
  await expect(page.locator('settings-privacy')).toBeVisible()
})

for (const [path, tag] of authPages) {
  test(`${path} renders ${tag}`, async ({ page }) => {
    await page.goto(`/${path.replace(/\/$/, '')}/`)
    await expect(page.locator(tag)).toBeVisible()
  })
}
