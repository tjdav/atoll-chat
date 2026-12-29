import { expect, test } from '@playwright/test'

test('a stale lazy auth chunk reloads once and keeps the page usable @auth', async ({ page }) => {
  let intercepted = false
  await page.route('**/assets/js/auth-client-*.js', async (route) => {
    if (intercepted) {
      await route.continue()
      return
    }
    intercepted = true
    await route.fulfill({
      status: 404,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>stale</title>'
    })
  })

  await page.goto('/recover/')
  await page.locator('app-auth-recover[data-auth-ready="true"]').waitFor()

  await page.locator('input[name="username"]').fill('SpatialPulse')
  await page.locator('input[name="code"]').fill('XDNG9Q4VM14MY0Q7AZBD')
  await page.locator('input[name="newPassword"]').fill('correct horse battery staple')
  await page.locator('input[name="confirmPassword"]').fill('correct horse battery staple')

  const reload = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  await page.locator('button[type="submit"]').click()
  await reload

  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('atoll_stale_build_reload'))).toBe('1')
  await page.locator('app-auth-recover[data-auth-ready="true"]').waitFor()
  await expect(page.locator('input[name="code"]')).toHaveAttribute('placeholder', 'XXXXXXXXXXXXXXXXXXXX')
  // Sensitive form fields are never persisted across the stale-build reload.
  await expect(page.locator('input[name="code"]')).toHaveValue('')
  await expect(page.locator('input[name="newPassword"]')).toHaveValue('')
})
