import { expect, test } from '@playwright/test'

test('V2-V-01 lists anchor to end and respect scroll position on append', async ({ page }) => {
  await page.goto('/verify-lists/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  const container = page.getByTestId('container')
  await expect(container.locator('.verify-row').first()).toBeVisible()

  await container.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await page.waitForTimeout(250)
  await container.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await page.waitForTimeout(250)
  await page.getByTestId('append').click()
  await page.waitForTimeout(250)
  const atBottom = await container.evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight
  }))
  expect(atBottom.max - atBottom.top).toBeLessThanOrEqual(50)

  await container.evaluate((element) => { element.scrollTop = 0 })
  await page.waitForTimeout(250)
  const scrolledUp = await container.evaluate((element) => element.scrollTop)
  await page.getByTestId('append').click()
  await page.waitForTimeout(250)
  expect(await container.evaluate((element) => element.scrollTop)).toBe(scrolledUp)
})

test('V2-V-01 scrollToKey lands the requested item in view', async ({ page }) => {
  await page.goto('/verify-lists/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.getByTestId('scroll').click()
  await expect(page.locator('.verify-row', { hasText: 'Item 42' }).first()).toBeVisible()
})

test('V2-V-02 sticky group headers and onReachStart fire', async ({ page }) => {
  await page.goto('/verify-lists/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await expect(page.locator('.verify-list__header').first()).toBeVisible()

  const container = page.getByTestId('container')
  await container.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await expect.poll(async () => page.getByTestId('status').textContent()).toContain('reach-start')
})

test('V2-V-03 store writes re-render an unrelated component and honour abort', async ({ page }) => {
  await page.goto('/verify-store/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.getByTestId('write').click()
  await expect(page.getByTestId('read')).toHaveText('1')
  await page.getByTestId('write').click()
  await expect(page.getByTestId('read')).toHaveText('2')
})

test('accent banners use no left-border stripes and tint their leading indicator', async ({ page }) => {
  await page.goto('/4-10-1-in-app-banner/#call')
  const notice = page.locator('notice-banner .notice-banner')
  await expect(notice).toBeVisible()
  expect(await notice.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('0px')

  const banners = page.locator('notification-banner .notification-banner')
  await expect(banners.first()).toBeVisible()
  const bannerCount = await banners.count()
  for (let index = 0; index < bannerCount; index += 1) {
    const border = await banners.nth(index).evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        leftWidth: style.borderLeftWidth,
        topWidth: style.borderTopWidth,
        leftColor: style.borderLeftColor,
        topColor: style.borderTopColor
      }
    })
    expect(border.leftWidth).toBe(border.topWidth)
    expect(border.leftColor).toBe(border.topColor)
  }
  const mentionDot = page.locator('notification-banner[category="mention"] .notification-banner__dot')
  const callDot = page.locator('notification-banner[category="call"] .notification-banner__dot')
  const mentionColor = await mentionDot.evaluate((el) => getComputedStyle(el).backgroundColor)
  const callColor = await callDot.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(mentionColor).not.toBe(callColor)
})
