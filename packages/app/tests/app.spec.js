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

for (const [path, tag] of authPages) {
  test(`${path} renders ${tag}`, async ({ page }) => {
    await page.goto(`/${path.replace(/\/$/, '')}/`)
    await expect(page.locator(tag)).toBeVisible()
  })
}
