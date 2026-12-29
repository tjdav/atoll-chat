import { expect, test } from '@playwright/test'

/**
 * Atoll Popup dialog anatomy (Atoll Design Spec §7): a centered 480px surface with a
 * 24px/700 title and a full-width vertical action stack, primary on top.
 */
const variations = [
  ['4-11-5-modal-confirm', 'Delete room'],
  ['4-11-5-modal-form', 'Change password'],
  ['4-11-5-modal-list', 'Blocked users'],
  ['4-11-5-modal-info', 'Recovery codes'],
  ['4-11-5-modal-interrupt', 'Incoming call'],
  ['4-11-5-modal-picker', 'Wallpaper'],
  ['4-11-5-modal-custom', 'Custom surface'],
  ['4-11-5-modal-nested', 'Linked devices'],
  ['4-11-5-modal-drawer', 'Room settings']
]

const dialog = (page) => page.locator('ui-modal [role="dialog"]')
const actions = (page) => page.locator('ui-modal .ui-modal__actions button:not([hidden])')

/** Opens a gallery page and waits for the client to hydrate its listeners. */
const open = async (page, path) => {
  await page.goto(`/${path}/`)
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  await expect(dialog(page)).toBeVisible()
}

const trackEvents = (page) => page.evaluate(() => {
  window.__modalEvents = []
  const el = document.querySelector('ui-modal')
  for (const name of ['modal-confirm', 'modal-cancel']) {
    el.addEventListener(name, () => window.__modalEvents.push(name.replace('modal-', '')))
  }
})
const events = (page) => page.evaluate(() => window.__modalEvents)

for (const [path, title] of variations) {
  test(`${path} follows the Atoll Popup dialog anatomy`, async ({ page }) => {
    await page.goto(`/${path}/`)
    const surface = dialog(page)
    await expect(surface).toBeVisible()

    const heading = surface.getByRole('heading', { name: title })
    await expect(heading).toHaveCSS('font-size', '24px')
    await expect(heading).toHaveCSS('font-weight', '700')
  })
}

test('modal actions are a full-width vertical stack with the primary first', async ({ page }) => {
  await page.goto('/4-11-5-modal-confirm/')
  await expect(dialog(page)).toHaveCSS('max-width', '480px')

  const buttons = actions(page)
  await expect(buttons).toHaveCount(2)
  await expect(buttons.nth(0)).toHaveText('Delete')
  await expect(buttons.nth(1)).toHaveText('Cancel')

  const [confirmBox, cancelBox, actionsBox] = await Promise.all([
    buttons.nth(0).boundingBox(),
    buttons.nth(1).boundingBox(),
    page.locator('ui-modal .ui-modal__actions').boundingBox()
  ])
  expect(confirmBox.y).toBeLessThan(cancelBox.y)
  expect(Math.abs(confirmBox.x - cancelBox.x)).toBeLessThan(1)
  expect(Math.abs(confirmBox.width - actionsBox.width)).toBeLessThan(1)
})

test('typed confirmation gates the destructive action', async ({ page }) => {
  await open(page, '4-11-5-modal-confirm')
  await trackEvents(page)

  const confirmBtn = actions(page).nth(0)
  await expect(confirmBtn).toBeDisabled()

  await page.locator('ui-modal input').fill('DELETE')
  await expect(confirmBtn).toBeEnabled()
  await confirmBtn.click()

  expect(await events(page)).toEqual(['confirm'])
})

test('cancel, escape and scrim clicks emit modal-cancel', async ({ page }) => {
  await open(page, '4-11-5-modal-form')
  await trackEvents(page)

  await page.keyboard.press('Escape')
  await page.locator('ui-modal .ui-modal__scrim').click({ position: { x: 4, y: 4 } })
  await actions(page).nth(1).click()

  expect(await events(page)).toEqual(['cancel', 'cancel', 'cancel'])
})

test('an incoming call does not dismiss on escape', async ({ page }) => {
  await open(page, '4-11-5-modal-interrupt')
  await trackEvents(page)

  await page.keyboard.press('Escape')
  expect(await events(page)).toEqual([])
})

test('the drawer is right-anchored and narrower than a modal', async ({ page }) => {
  await page.goto('/4-11-5-modal-drawer/')
  const surface = dialog(page)
  await expect(surface).toHaveCSS('max-width', '420px')
  await expect(surface).toHaveCSS('padding-left', '32px')
  await expect(surface).toHaveCSS('padding-top', '32px')

  const [surfaceBox, viewport] = await Promise.all([
    surface.boundingBox(),
    page.evaluate(() => ({ width: window.innerWidth }))
  ])
  expect(Math.round(surfaceBox.x + surfaceBox.width)).toBe(viewport.width)
  const headingBox = await surface.getByRole('heading', { name: 'Room settings' }).boundingBox()
  expect(headingBox.x).toBeGreaterThanOrEqual(surfaceBox.x + 16)
})

test('the nested presentation has a back arrow, no scrim tint and no close button', async ({ page }) => {
  await page.goto('/4-11-5-modal-nested/')
  const surface = dialog(page)
  await expect(surface).toHaveCSS('max-width', 'none')
  await expect(surface).toHaveCSS('padding-left', '32px')
  await expect(surface).toHaveCSS('padding-top', '32px')
  await expect(page.locator('ui-modal .ui-modal__back')).toBeVisible()
  await expect(page.locator('ui-modal .ui-modal__close')).toBeHidden()
  await expect(page.locator('ui-modal .ui-modal__scrim')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})


test('the subpage presentation is a non-modal region with GPU-friendly slide motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/4-11-5-modal-subpage/')
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  const region = page.getByRole('region', { name: 'Linked devices' })
  await expect(region).toBeVisible()
  await expect(page.locator('ui-modal [role="dialog"]')).toHaveCount(0)
  await expect(region).not.toHaveAttribute('aria-modal', 'true')
  await expect(region.locator('.ui-modal__back')).toBeVisible()
  await expect(region.locator('.ui-modal__back ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
  const motion = await region.evaluate((el) => {
    const css = getComputedStyle(el)
    return {
      transitionProperty: css.transitionProperty,
      transitionDuration: css.transitionDuration,
      willChange: css.willChange,
      translate: css.translate,
      position: css.position
    }
  })
  expect(motion.transitionProperty).toContain('translate')
  expect(motion.transitionProperty).toContain('opacity')
  expect(motion.transitionDuration).not.toBe('0s, 0s')
  expect(motion.willChange).toContain('translate')
  expect(motion.position).not.toBe('fixed')
  expect(motion.translate).not.toBe('none')
})

test('drawer headers expose the back chevron on compact layouts only', async ({ page }) => {
  await page.goto('/4-11-5-modal-drawer/')
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  const compact = await page.evaluate(() => matchMedia('(max-width: 767px), (max-width: 1023px) and (orientation: portrait)').matches)
  const back = page.locator('ui-modal .ui-modal__back')
  if (compact) {
    await expect(back).toBeVisible()
    await expect(back.locator('ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
  } else {
    await expect(back).toBeHidden()
  }
})

test('fullscreen presentation fills the viewport with top close X and fixed actions', async ({ page }) => {
  await page.goto('/4-11-5-modal-form/')
  await page.locator('ui-modal').evaluate((el) => {
    el.setModalProps({
      presentation: 'fullscreen',
      variant: 'form',
      confirmLabel: 'Create room',
      cancelLabel: 'Cancel',
      hideCancel: true,
      title: 'Create room'
    })
  })
  const scrim = page.locator('ui-modal .ui-modal__scrim')
  const surface = dialog(page)
  await expect(scrim).toHaveAttribute('data-presentation', 'fullscreen')
  const [surfaceBox, viewport, closeBox] = await Promise.all([
    surface.boundingBox(),
    page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
    page.locator('ui-modal .ui-modal__close').boundingBox()
  ])
  expect(Math.abs(surfaceBox.width - viewport.width)).toBeLessThan(1)
  expect(Math.abs(surfaceBox.height - viewport.height)).toBeLessThan(1)
  await expect(surface).toHaveCSS('border-radius', '0px')
  await expect(page.locator('ui-modal .ui-modal__header-cancel')).toHaveCount(0)
  await expect(page.locator('ui-modal .ui-modal__close')).toBeVisible()
  await expect(page.locator('ui-modal .ui-modal__close')).toHaveAttribute('aria-label', 'Close')
  expect(closeBox.x).toBeGreaterThan(surfaceBox.x + surfaceBox.width / 2)
  expect(closeBox.y).toBeLessThan(surfaceBox.y + 80)
  await expect(page.locator('ui-modal .ui-modal__actions .c-btn--secondary')).toBeHidden()
  await expect(actions(page)).toHaveCount(1)
  await expect(actions(page).nth(0)).toHaveText('Create room')

  const layout = await page.evaluate(() => {
    const modal = document.querySelector('ui-modal .ui-modal')
    const content = document.querySelector('ui-modal .ui-modal__content')
    const actionsEl = document.querySelector('ui-modal .ui-modal__actions')
    return {
      modalOverflow: getComputedStyle(modal).overflow,
      contentOverflowY: getComputedStyle(content).overflowY,
      contentFlex: getComputedStyle(content).flexGrow,
      actionsPosition: getComputedStyle(actionsEl).flexShrink
    }
  })
  expect(layout.modalOverflow).toBe('hidden')
  expect(layout.contentOverflowY).toBe('auto')
  expect(layout.contentFlex).toBe('1')
  expect(layout.actionsPosition).toBe('0')
})

test('busy modals lock dismissal and actions', async ({ page }) => {
  await page.goto('/4-11-5-modal-form/')
  await trackEvents(page)
  await page.locator('ui-modal').evaluate((el) => {
    el.setModalProps({ variant: 'form', confirmLabel: 'Create room', cancelLabel: 'Cancel', busy: true, confirmDisabled: false })
  })
  const surface = dialog(page)
  await expect(surface).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('ui-modal .ui-modal__actions button').nth(0)).toBeDisabled()
  await expect(page.locator('ui-modal .ui-modal__actions button').nth(1)).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.locator('ui-modal .ui-modal__scrim').click({ position: { x: 4, y: 4 } })
  expect(await events(page)).toEqual([])

  await page.locator('ui-modal').evaluate((el) => el.setModalProps({ busy: false }))
  await expect(surface).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('ui-modal .ui-modal__actions button').nth(0)).toBeEnabled()
  await page.keyboard.press('Escape')
  expect(await events(page)).toEqual(['cancel'])
})
