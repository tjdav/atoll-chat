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

for (const [path, tag] of authPages) {
  test(`${path} renders ${tag}`, async ({ page }) => {
    await page.goto(`/${path.replace(/\/$/, '')}/`)
    await expect(page.locator(tag)).toBeVisible()
  })
}
