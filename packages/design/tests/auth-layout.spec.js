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

    const field = page.locator('ui-input:visible').first()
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

    const brandLogo = page.locator('.auth-logo').first()
    await expect(brandLogo).toBeVisible()
    await expect(brandLogo).toHaveAttribute('src', '/atoll-logo.svg')
    const logoBox = await brandLogo.boundingBox()
    expect(logoBox.width).toBe(96)
    expect(logoBox.height).toBe(96)
    const wordmark = page.locator('.auth-wordmark').first()
    await expect(wordmark).toBeVisible()
    await expect(wordmark).toHaveAttribute('src', '/atoll-logo-text.svg')
    const wordmarkBox = await wordmark.boundingBox()
    expect(wordmarkBox.height).toBe(24)
    expect(await brandLogo.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
    expect(await wordmark.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    await expect(page.locator('.auth-footer')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('Self-hosted')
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

test('register invite gate is shown only for invite-required instances', async ({ page }) => {
  await page.goto('/4-1-2-register/#invite-gate')
  const invite = page.locator('input[name="invite"]')
  await expect(invite).toBeVisible()
  await expect(page.locator('ui-input').first()).toContainText('Invite code')
  await expect(page.getByText('Enter the invite code from your server admin to continue.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
  await expect(page.locator('input[name="username"]')).toBeHidden()
  await expect(page.locator('.altcha')).toBeVisible()

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

test('open registration omits the invite gate', async ({ page }) => {
  await page.goto('/4-1-2-register/#choose-own')
  await expect(page.locator('input[name="invite"]')).toBeHidden()
  await expect(page.locator('input[name="username"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
})

test('register preference and generated style controls are labelled and accessible', async ({ page }) => {
  await page.goto('/4-1-2-register/#generate-one')
  const preference = page.getByRole('radiogroup', { name: 'Username preference' })
  await expect(preference).toBeVisible()
  await expect(page.getByText('Username preference', { exact: true })).toBeVisible()
  await expect(page.getByText('Pick a name you’ll remember, or let Atoll generate a random one that isn’t tied to your identity.')).toBeVisible()
  await expect(preference.getByRole('radio', { name: 'Generate one' })).toHaveAttribute('aria-checked', 'true')
  await expect(preference.getByRole('radio', { name: 'Generate one' })).toHaveAttribute('tabindex', '0')
  await expect(preference.getByRole('radio', { name: 'Choose your own' })).toHaveAttribute('tabindex', '-1')

  const style = page.getByRole('radiogroup', { name: 'Username style' })
  await expect(style).toBeVisible()
  await expect(page.getByText('Username style', { exact: true })).toBeVisible()
  await expect(page.getByText('Ocean uses sea-inspired words; Forest uses woodland words.', { exact: true })).toBeVisible()
  await expect(style.getByRole('radio', { name: 'Ocean' })).toHaveAttribute('aria-checked', 'true')
  await expect(style.getByRole('radio', { name: 'Forest' })).toHaveAttribute('tabindex', '-1')

  const names = (await page.locator('.candidate-list li').allTextContents()).map((text) => text.trim())
  expect(names).toHaveLength(5)
  expect(new Set(names).size).toBe(5)
  for (const name of names) expect(name).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[1-9]\d{3}$/)

  const why = page.locator('.username-why')
  await expect(why.locator('summary')).toHaveText('Why generate a username?')
  await expect(why).not.toHaveAttribute('open', '')
  await why.locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(why).toHaveAttribute('open', '')
  await expect(why).toContainText('A username is an identifier, not a secret:')
  await expect(why).toContainText('A server operator holding the username key can still test candidate usernames offline')
  await expect(why).toContainText('not to hide your account from the server operator')
})

test('generated register and save screens fit a 320px viewport with four-word usernames', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  await page.goto('/4-1-2-register/#generate-one')
  await page.locator('.username-why summary').click()
  const registerOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(registerOverflow).toBeLessThanOrEqual(1)

  await page.goto('/4-1-3-username-save/#pending')
  await expect(page.locator('.save-username')).toHaveText('coral-quiet-dolphin-lagoon-4729')
  const saveOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(saveOverflow).toBeLessThanOrEqual(1)
})

test('register places ALTCHA directly before submit and links form errors to the active input', async ({ page }) => {
  await page.goto('/4-1-2-register/#generate-one')
  const password = await page.locator('ui-input[name="password"]').boundingBox()
  const altcha = await page.locator('.altcha').boundingBox()
  const submit = await page.locator('[data-testid="submit"]').boundingBox()
  expect(altcha.y).toBeGreaterThan(password.y + password.height)
  expect(submit.y).toBeGreaterThanOrEqual(altcha.y + altcha.height)
  expect(await page.locator('ui-input[name="password"] input').getAttribute('aria-describedby')).toContain('auth-register-message')

  await page.goto('/4-1-2-register/#invite-gate')
  const invite = page.locator('ui-input[name="invite"]')
  await expect(invite).toBeVisible()
  await expect(page.locator('.altcha')).toBeVisible()
  const inviteBox = await invite.boundingBox()
  const gateAltcha = await page.locator('.altcha').boundingBox()
  const gateSubmit = await page.locator('[data-testid="submit"]').boundingBox()
  expect(gateAltcha.y).toBeGreaterThan(inviteBox.y + inviteBox.height)
  expect(gateSubmit.y).toBeGreaterThanOrEqual(gateAltcha.y + gateAltcha.height)
  expect(await invite.locator('input').getAttribute('aria-describedby')).toContain('auth-register-message')
})

test('recovery codes screen has no axe violations', async ({ page }) => {
  await page.goto('/4-1-4-recovery-codes/')
  await expect(page.locator('.code-grid ui-copy-field input').first()).toBeVisible()
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map((v) => `${v.id}: ${v.nodes.length}`)
  expect(violations, `4-1-4-recovery-codes: ${violations.join(', ')}`).toEqual([])
})

test('auth screens have no axe violations', async ({ page }) => {
  for (const path of authPages) {
    await page.goto(`/${path}/`)
    const results = await new AxeBuilder({ page }).analyze()
    const violations = results.violations.map((v) => `${v.id}: ${v.nodes.length}`)
    expect(violations, `${path}: ${violations.join(', ')}`).toEqual([])
  }
  await page.goto('/4-1-2-register/#generate-one')
  await page.locator('.username-why summary').click()
  const generated = await new AxeBuilder({ page }).analyze()
  const violations = generated.violations.map((v) => `${v.id}: ${v.nodes.length}`)
  expect(violations, `4-1-2-register#generate-one: ${violations.join(', ')}`).toEqual([])
  await page.goto('/4-1-2-register/#invite-gate')
  const gate = await new AxeBuilder({ page }).analyze()
  const gateViolations = gate.violations.map((v) => `${v.id}: ${v.nodes.length}`)
  expect(gateViolations, `4-1-2-register#invite-gate: ${gateViolations.join(', ')}`).toEqual([])
})
