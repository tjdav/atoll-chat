import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const authPages = ['4-1-1-login', '4-1-2-register', '4-1-5-recovery']

for (const path of authPages) {
  test(`${path} uses the shared flat auth surface and inputs`, async ({ page }) => {
    await page.goto(`/${path}/`)
    const card = page.locator('.auth-card').first()
    await expect(card).toBeVisible()
    const style = await card.evaluate((el) => {
      const css = getComputedStyle(el)
      return { border: css.borderTopWidth, shadow: css.boxShadow, background: css.backgroundColor }
    })
    expect(style.border).toBe('0px')
    expect(style.shadow).toBe('none')
    expect(style.background).toBe('rgba(0, 0, 0, 0)')

    const field = page.locator('ui-input').first()
    const input = field.locator('input')
    const inputStyle = await input.evaluate((el) => {
      const css = getComputedStyle(el)
      return { height: css.height, radius: css.borderTopLeftRadius, border: css.borderTopColor, width: css.borderTopWidth }
    })
    expect(inputStyle.height).toBe('48px')
    expect(inputStyle.radius).toBe('8px')
    expect(inputStyle.border).toBe('rgb(138, 138, 138)')
    expect(inputStyle.width).toBe('1px')

    const label = field.locator('.ui-input__label')
    await expect(label).toBeVisible()
    const labelStyle = await label.evaluate((el) => {
      const css = getComputedStyle(el)
      return { weight: css.fontWeight, color: css.color }
    })
    expect(labelStyle.weight).toBe('500')
    expect(labelStyle.color).toBe('rgb(17, 17, 17)')
    await expect(field.locator('.ui-input__required')).toBeVisible()

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    const ids = await page.locator('ui-input [id]').evaluateAll((els) => els.map((el) => el.id))
    expect(new Set(ids).size).toBe(ids.length)
  })
}

test('password visibility toggle is accessible, preserves value and never submits', async ({ page }) => {
  await page.goto('/4-1-1-login/')
  const input = page.locator('ui-input[type="password"] input')
  const toggle = page.locator('ui-input[type="password"] .ui-input__reveal')
  await input.fill('correct horse battery staple')
  await expect(input).toHaveAttribute('type', 'password')
  await expect(toggle).toHaveAttribute('aria-label', 'Show password')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(input).toHaveAttribute('aria-describedby', /auth-login-message/)
  const box = await toggle.boundingBox()
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await toggle.click()
  await expect(input).toHaveAttribute('type', 'text')
  await expect(input).toHaveValue('correct horse battery staple')
  await expect(toggle).toHaveAttribute('aria-label', 'Hide password')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle.locator('ui-icon')).toHaveAttribute('name', 'eye-closed')
  await toggle.click()
  await expect(input).toHaveAttribute('type', 'password')
  await expect(input).toHaveValue('correct horse battery staple')
})

test('auth screens scroll in phone landscape without clipping the password field', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await page.goto('/4-1-1-login/')
  const password = page.locator('ui-input[type="password"]')
  await expect(password).toBeVisible()
  await page.locator('ui-input[type="password"] .ui-input__reveal').click()
  const visible = await password.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    el.scrollIntoView({ block: 'center' })
    const next = el.getBoundingClientRect()
    return { height: next.height, viewport: innerHeight, inView: rect.height > 0 && next.top >= 0 && next.bottom <= innerHeight }
  })
  expect(visible.height).toBeGreaterThan(0)
  expect(visible.inView).toBe(true)
})

test('dark theme uses contrast-safe input borders and focus rings', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/4-1-1-login/')
  const input = page.locator('ui-input input').first()
  const idle = await input.evaluate((el) => {
    const css = getComputedStyle(el)
    return { border: css.borderTopColor, background: css.backgroundColor }
  })
  expect(idle.border).toBe('rgb(122, 122, 122)')
  expect(idle.background).toBe('rgb(26, 26, 26)')
  await input.focus()
  await expect(input).toBeFocused()
  await page.waitForTimeout(50)
  const focused = await input.evaluate((el) => {
    const css = getComputedStyle(el)
    return { border: css.borderTopColor, outline: css.outlineColor, outlineWidth: css.outlineWidth }
  })
  expect(focused.border).toBe('rgb(77, 208, 196)')
  expect(focused.outline).toBe('rgb(77, 208, 196)')
  expect(focused.outlineWidth).toBe('2px')
})

test('auth screens have no axe violations', async ({ page }) => {
  for (const path of authPages) {
    await page.goto(`/${path}/`)
    const results = await new AxeBuilder({ page }).analyze()
    const violations = results.violations.map((v) => `${v.id}: ${v.nodes.length}`)
    expect(violations, `${path}: ${violations.join(', ')}`).toEqual([])
  }
})
