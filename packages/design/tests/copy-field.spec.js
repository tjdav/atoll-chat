import { expect, test } from '@playwright/test'

test('ui-copy-field copies its value and shows copied feedback', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/4-12-1-primitives/')
  const field = page.locator('ui-copy-field').first()
  const input = field.locator('input')
  const button = field.locator('.ui-copy-field__button')
  await expect(input).toHaveValue('WELCOME-2026')
  await expect(input).toHaveAttribute('readonly', '')
  await expect(page.getByRole('textbox', { name: 'Invite code' })).toHaveValue('WELCOME-2026')
  await expect(button).toHaveAttribute('aria-label', 'Copy invite code')

  await page.evaluate(() => {
    window.__copyEvents = []
    document.querySelector('ui-copy-field').addEventListener('copy-result', (event) => {
      window.__copyEvents.push(event.detail)
    })
  })
  await button.click()
  await expect(button).toHaveAttribute('aria-label', 'Copied')
  await expect(button).toHaveAttribute('data-copied', 'true')
  await expect(button).toHaveAttribute('data-copy-state', 'copied')
  await expect(button.locator('ui-icon')).toHaveAttribute('name', 'check-circle')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('WELCOME-2026')
  expect(await page.evaluate(() => window.__copyEvents)).toEqual([{ copied: true, value: 'WELCOME-2026' }])
})

test('ui-copy-field selects the displayed value and copies copy-value', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/4-12-1-primitives/')
  const field = page.locator('ui-copy-field').nth(1)
  const input = field.locator('input')
  await expect(input).toHaveValue('7KDQ-2M4P-9RTX-6VBN-Z3YH')
  await expect(page.getByRole('textbox', { name: 'Recovery code 1' })).toBeVisible()

  await input.click()
  expect(await input.evaluate((el) => el.selectionStart === 0 && el.selectionEnd === el.value.length)).toBe(true)
  await field.locator('.ui-copy-field__button').click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('7KDQ2M4P9RTX6VBNZ3YH')
})

test('ui-copy-field surfaces a failed copy and resets', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('denied') } }
    })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => false
    })
  })
  await page.goto('/4-12-1-primitives/')
  const field = page.locator('ui-copy-field').first()
  const button = field.locator('.ui-copy-field__button')
  await button.click()
  await expect(button).toHaveAttribute('aria-label', 'Could not copy')
  await expect(button).toHaveAttribute('data-copy-state', 'failed')
  await expect(button.locator('ui-icon')).toHaveAttribute('name', 'danger-triangle')
})

test('ui-copy-field reacts to value and label attribute updates after mount', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/4-12-1-primitives/')
  const field = page.locator('ui-copy-field').first()
  const input = field.locator('input')
  const button = field.locator('.ui-copy-field__button')
  await page.evaluate(() => {
    const el = document.querySelector('ui-copy-field')
    el.setAttribute('value', 'NEW-CODE')
    el.setAttribute('copy-value', 'NEWCODE')
    el.setAttribute('copy-label', 'Copy new code')
    el.setAttribute('copied-label', 'New code copied')
  })
  await expect(input).toHaveValue('NEW-CODE')
  await expect(button).toHaveAttribute('aria-label', 'Copy new code')
  await button.click()
  await expect(button).toHaveAttribute('aria-label', 'New code copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('NEWCODE')
})
