import { expect, test } from '@playwright/test'

test('auth gate renders the shared components', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Atoll Chat' })).toBeVisible()
  await expect(page.locator('ui-avatar')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
})

const authPages = [
  ['4-1-2-register/', 'auth-register'],
  ['4-1-3-username-save/', 'auth-username-save'],
  ['4-1-4-recovery-codes/', 'auth-recovery-codes'],
  ['4-1-5-recovery/', 'auth-recover'],
  ['4-1-6-account/', 'auth-account-state'],
  ['app/', 'chat-app-shell']
]

for (const [path, tag] of authPages) {
  test(`${path} renders ${tag}`, async ({ page }) => {
    await page.goto(`/${path.replace(/\/$/, '')}/`)
    await expect(page.locator(tag)).toBeVisible()
  })
}
