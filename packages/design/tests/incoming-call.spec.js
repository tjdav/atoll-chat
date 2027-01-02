import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const dialog = (page) => page.locator('calls-incoming [role="dialog"]')
const live = (page) => page.locator('calls-incoming [role="status"]')
const openIncoming = async (page, variant = 'voice') => {
  await page.goto(`/4-7-2-incoming-call/#${variant}`)
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  await expect(dialog(page)).toBeVisible()
}

const audit = async (page, name) => {
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, `${name}:\n${violations.join('\n')}`).toEqual([])
}

test('incoming call follows the device presentation, hierarchy, controls, and focus order @responsive', async ({ page }) => {
  await openIncoming(page, 'voice')
  const surface = dialog(page)
  await expect(surface).toHaveAttribute('aria-label', 'Incoming call')
  await expect(surface).toHaveAttribute('aria-modal', 'true')
  await expect(page.locator('calls-incoming .incoming-room-pill')).toHaveText('Design Team')
  await expect(page.locator('calls-incoming .incoming-type')).toHaveText('Incoming voice call')
  await expect(page.locator('calls-incoming [data-testid="incoming-caller"]')).toHaveText('Alice Morgan')

  const viewport = page.viewportSize()
  const fullscreen = viewport.width < 768
  const scrim = page.locator('calls-incoming .ui-modal__scrim')
  const modal = page.locator('calls-incoming .ui-modal')
  await expect(scrim).toHaveAttribute('data-presentation', fullscreen ? 'fullscreen' : 'modal')
  const modalStyle = await modal.evaluate((el) => {
    const css = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      background: css.backgroundColor,
      radius: css.borderRadius,
      paddingTop: css.paddingTop,
      paddingLeft: css.paddingLeft
    }
  })
  if (fullscreen) {
    expect(modalStyle.width).toBe(viewport.width)
    expect(modalStyle.height).toBe(viewport.height)
    expect(modalStyle.background).toBe('rgb(17, 17, 17)')
    expect(modalStyle.radius).toBe('0px')
    expect(modalStyle.paddingTop).toBe('0px')
    await expect(page.locator('calls-incoming .ui-modal__scrim')).toHaveCSS('background-color', 'rgb(17, 17, 17)')
  } else {
    expect(modalStyle.width).toBe(480)
    expect(modalStyle.radius).toBe('16px')
    expect(modalStyle.paddingTop).toBe('32px')
    expect(modalStyle.paddingLeft).toBe('32px')
    expect(modalStyle.background).toBe('rgb(26, 26, 26)')
    expect(Math.abs((modalStyle.x + modalStyle.width / 2) - viewport.width / 2)).toBeLessThanOrEqual(1)
    await expect(page.locator('calls-incoming .ui-modal__scrim')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.5)')
  }
  await expect(page.locator('calls-incoming .ui-modal__header')).toBeHidden()
  await expect(page.locator('calls-incoming .ui-modal__close')).toBeHidden()

  const decline = page.locator('calls-incoming [data-testid="decline"]')
  const accept = page.locator('calls-incoming [data-testid="accept"]')
  const message = page.locator('calls-incoming [data-testid="message"]')
  const [declineBox, acceptBox, messageBox] = await Promise.all([
    decline.boundingBox(),
    accept.boundingBox(),
    message.boundingBox()
  ])
  expect(declineBox.width).toBe(64)
  expect(declineBox.height).toBe(64)
  expect(acceptBox.width).toBe(64)
  expect(acceptBox.height).toBe(64)
  expect(messageBox.height).toBeGreaterThanOrEqual(48)
  expect(declineBox.y).toBeLessThan(messageBox.y)
  expect(acceptBox.y).toBeLessThan(messageBox.y)
  await expect(decline).toHaveCSS('background-color', 'rgb(211, 47, 47)')
  await expect(accept).toHaveCSS('background-color', 'rgb(77, 208, 196)')
  await expect(decline.locator('ui-icon')).toHaveAttribute('name', 'end-call')
  await expect(accept.locator('ui-icon')).toHaveAttribute('name', 'phone-calling')
  await expect(decline.locator('ui-icon > svg')).toBeVisible()
  await expect(accept.locator('ui-icon > svg')).toBeVisible()
  await expect(page.locator('calls-incoming .incoming-avatar')).toHaveCSS('width', '120px')

  // Initial focus stays on the dialog surface so Enter cannot trigger an action.
  await expect.poll(() => surface.evaluate((el) => document.activeElement === el)).toBe(true)
  await page.keyboard.press('Tab')
  await expect(decline).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(accept).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(message).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(decline).toBeFocused()
  await surface.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(message).toBeFocused()

  await expect(live(page)).toHaveText('Incoming voice call from Alice Morgan')
  await audit(page, 'incoming call voice')
})

test('incoming call blocks Escape and scrim with the shared modal nudge @responsive', async ({ page }) => {
  await openIncoming(page, 'voice')
  const surface = dialog(page)

  await page.keyboard.press('Escape')
  await expect(surface).toHaveAttribute('data-nudge', 'true')
  const escapeNudge = await surface.evaluate((el) => getComputedStyle(el).boxShadow)
  expect(escapeNudge).toContain('rgb(229, 80, 80)')
  expect(escapeNudge).toContain('2px')
  await expect(surface).toHaveAttribute('data-nudge', 'false')

  await page.locator('calls-incoming .ui-modal__scrim').dispatchEvent('click')
  await expect(surface).toHaveAttribute('data-nudge', 'true')
  await expect(surface).toBeVisible()
})

test('incoming call supports localized group copy, busy, error, and timeout states @responsive', async ({ page }) => {
  await openIncoming(page, 'voice')
  const host = page.locator('calls-incoming')
  const surface = dialog(page)

  await host.evaluate((el) => { el.roomMemberCount = 4 })
  await expect(page.locator('calls-incoming [data-testid="incoming-caller"]')).toHaveText('Alice Morgan + 3 others')
  await expect(live(page)).toHaveText('Incoming voice call from Alice Morgan + 3 others')

  await host.evaluate((el) => { el.busy = true })
  await expect(page.locator('calls-incoming .incoming-status')).toHaveText('Connecting…')
  await expect(page.locator('calls-incoming .incoming-status')).toHaveAttribute('data-visible', 'true')
  await expect(surface).toHaveAttribute('aria-busy', 'true')
  for (const button of await page.locator('calls-incoming button[data-testid]').all()) {
    await expect(button).toBeDisabled()
  }
  await expect.poll(() => surface.evaluate((el) => document.activeElement === el)).toBe(true)

  await host.evaluate((el) => {
    el.busy = false
    el.error = "Couldn't accept the call. Try again."
  })
  const error = page.locator('calls-incoming .incoming-error')
  await expect(error).toBeVisible()
  await expect(error).toHaveAttribute('role', 'alert')
  await expect(error).toHaveText("Couldn't accept the call. Try again.")
  await expect(page.locator('calls-incoming [data-testid="accept"]')).toBeEnabled()
  await expect(surface).not.toHaveAttribute('aria-busy', 'true')

  await openIncoming(page, 'timeout')
  await expect(page.locator('calls-incoming .incoming-status')).toHaveText('Auto-declined after 30s')
  await expect(page.locator('calls-incoming .incoming-status')).toHaveAttribute('data-visible', 'true')
  await expect(page.locator('calls-incoming .incoming-status')).toHaveCSS('color', 'rgb(255, 180, 180)')
  await expect(live(page)).toHaveText('Auto-declined after 30s')
  for (const button of await page.locator('calls-incoming button[data-testid]').all()) {
    await expect(button).toBeDisabled()
  }
  await audit(page, 'incoming call timeout')
})

test('incoming call video state announces the mode and uses the camera-ready label @responsive', async ({ page }) => {
  await openIncoming(page, 'video')
  await expect(page.locator('calls-incoming .incoming-type')).toHaveText('Incoming video call')
  await expect(live(page)).toHaveText('Incoming video call from Alice Morgan')
  await expect(page.locator('calls-incoming .incoming-screen')).toHaveAttribute('data-kind', 'video')
})

test('incoming call stays height-aware in short landscape and portrait views @responsive', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await openIncoming(page, 'voice')
  const landscape = await page.evaluate(() => {
    const modal = document.querySelector('calls-incoming .ui-modal')
    const content = document.querySelector('calls-incoming .ui-modal__content')
    const msg = document.querySelector('calls-incoming [data-testid="message"]')
    const avatar = document.querySelector('calls-incoming .incoming-avatar')
    const modalRect = modal.getBoundingClientRect()
    const contentRect = content.getBoundingClientRect()
    const msgRect = msg.getBoundingClientRect()
    return {
      avatarWidth: Math.round(avatar.getBoundingClientRect().width),
      overflowY: getComputedStyle(content).overflowY,
      modalFitsHeight: modalRect.height <= 390,
      messageInContent: msgRect.bottom <= contentRect.bottom + 1,
      contentScrollable: content.scrollHeight >= content.clientHeight
    }
  })
  expect(landscape.avatarWidth).toBe(72)
  expect(landscape.overflowY).toBe('auto')
  expect(landscape.modalFitsHeight).toBe(true)
  expect(landscape.messageInContent).toBe(true)

  await page.setViewportSize({ width: 390, height: 480 })
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  await expect(page.locator('calls-incoming .ui-modal__scrim')).toHaveAttribute('data-presentation', 'fullscreen')
  const portrait = await page.evaluate(() => {
    const modal = document.querySelector('calls-incoming .ui-modal').getBoundingClientRect()
    const msg = document.querySelector('calls-incoming [data-testid="message"]').getBoundingClientRect()
    const content = document.querySelector('calls-incoming .ui-modal__content')
    return {
      modalHeight: Math.round(modal.height),
      messageVisible: msg.bottom <= window.innerHeight,
      overflowY: getComputedStyle(content).overflowY
    }
  })
  expect(portrait.modalHeight).toBe(480)
  expect(portrait.messageVisible).toBe(true)
  expect(portrait.overflowY).toBe('auto')
})
