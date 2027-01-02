import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'

const audit = async (page, name) => {
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, `${name}:\n${violations.join('\n')}`).toEqual([])
}

const incomingAvatar = (page) => page.locator('calls-incoming .incoming-avatar__img')

const receiveIncoming = async (page, payload) => {
  await page.evaluate((data) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return ctx.call.receiveIncoming(data)
  }, payload)
}

test('incoming call overlay follows device presentation, focus, live status, and blocked dismiss @calls @a11y @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  const trigger = page.locator('[data-action="create-room"]')
  await trigger.waitFor()
  await trigger.focus()
  await receiveIncoming(page, {
    callId: 'call-layout',
    roomId: 'room-layout',
    roomName: 'Design Team',
    callerName: 'Alice Morgan',
    callerUserId: 'u-alice',
    mode: 'voice',
    roomMemberCount: 4
  })

  const incoming = page.locator('calls-incoming')
  const surface = incoming.locator('[role="dialog"]')
  await expect(incoming).toBeVisible()
  await expect(surface).toBeVisible()
  await expect(surface).toHaveAttribute('aria-label', 'Incoming call')
  await expect(surface).toHaveAttribute('aria-modal', 'true')
  await expect(page.locator('.surface-host__overlay-header')).toBeHidden()
  await expect(page.locator('.surface-host__overlay-close')).toBeHidden()
  await expect(incoming.locator('.surface-host__overlay-header')).toHaveCount(0)
  await expect(incoming.locator('.incoming-room-pill')).toHaveText('Design Team')
  await expect(incoming.locator('.incoming-type')).toHaveText('Incoming voice call')
  await expect(incoming.locator('[data-testid="incoming-caller"]')).toHaveText('Alice Morgan + 3 others')

  const viewport = page.viewportSize()
  const fullscreen = viewport.width < 768
  await expect(incoming.locator('.ui-modal__scrim')).toHaveAttribute('data-presentation', fullscreen ? 'fullscreen' : 'modal')
  const modal = incoming.locator('.ui-modal')
  const box = await modal.boundingBox()
  if (fullscreen) {
    expect(Math.round(box.width)).toBe(viewport.width)
    expect(Math.round(box.height)).toBe(viewport.height)
    await expect(modal).toHaveCSS('background-color', 'rgb(17, 17, 17)')
  } else {
    expect(Math.round(box.width)).toBe(480)
    await expect(modal).toHaveCSS('padding-top', '32px')
    await expect(modal).toHaveCSS('border-radius', '16px')
    expect(Math.abs((box.x + box.width / 2) - viewport.width / 2)).toBeLessThanOrEqual(1)
    await expect(incoming.locator('.ui-modal__scrim')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.5)')
  }
  await expect(incoming.locator('.ui-modal__header')).toBeHidden()

  const decline = incoming.locator('[data-testid="decline"]')
  const accept = incoming.locator('[data-testid="accept"]')
  const message = incoming.locator('[data-testid="message"]')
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
  expect(messageBox.y).toBeGreaterThan(declineBox.y)
  expect(messageBox.y).toBeGreaterThan(acceptBox.y)
  await expect(decline).toHaveCSS('background-color', 'rgb(211, 47, 47)')
  await expect(accept).toHaveCSS('background-color', 'rgb(77, 208, 196)')
  await expect(decline.locator('ui-icon')).toHaveAttribute('name', 'end-call')
  await expect(accept.locator('ui-icon')).toHaveAttribute('name', 'phone-calling')
  await expect(decline.locator('ui-icon > svg')).toBeVisible()
  await expect(accept.locator('ui-icon > svg')).toBeVisible()
  await expect(incoming.locator('.incoming-avatar')).toHaveCSS('width', '120px')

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

  const live = incoming.locator('[role="status"]')
  await expect(live).toHaveText('Incoming voice call from Alice Morgan + 3 others')
  await audit(page, 'incoming call')

  await page.keyboard.press('Escape')
  await expect(surface).toHaveAttribute('data-nudge', 'true')
  await expect(incoming).toBeVisible()
  const nudgeShadow = await surface.evaluate((el) => getComputedStyle(el).boxShadow)
  expect(nudgeShadow).toContain('rgb(229, 80, 80)')
  expect(nudgeShadow).toContain('2px')
  await expect(surface).toHaveAttribute('data-nudge', 'false')
  await incoming.locator('.ui-modal__scrim').dispatchEvent('click')
  await expect(surface).toHaveAttribute('data-nudge', 'true')
  await expect(incoming).toBeVisible()

  await decline.click()
  await expect(incoming).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('incoming call accept shows busy/error and can retry into the active call @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  let attempts = 0
  let releaseJoin
  const joinGate = new Promise((resolve) => { releaseJoin = resolve })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, async (route) => {
    attempts += 1
    if (attempts === 1) {
      await joinGate
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'unavailable' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ call_id: 'call-accepted', participants: [] })
    })
  })

  await receiveIncoming(page, {
    callId: 'call-accepted',
    roomId: 'room-accepted',
    roomName: 'Lounge',
    callerName: 'Alice Morgan',
    callerUserId: 'u-alice',
    mode: 'voice'
  })
  const incoming = page.locator('calls-incoming')
  const accept = incoming.locator('[data-testid="accept"]')
  const decline = incoming.locator('[data-testid="decline"]')
  const message = incoming.locator('[data-testid="message"]')
  const surface = incoming.locator('[role="dialog"]')
  await expect(accept).toBeVisible()

  await accept.click()
  await expect(incoming.locator('.incoming-status')).toHaveText('Connecting…')
  await expect(incoming.locator('.incoming-status')).toHaveAttribute('data-visible', 'true')
  await expect(surface).toHaveAttribute('aria-busy', 'true')
  await expect(accept).toBeDisabled()
  await expect(decline).toBeDisabled()
  await expect(message).toBeDisabled()
  await expect.poll(() => surface.evaluate((el) => document.activeElement === el)).toBe(true)

  releaseJoin()
  const error = incoming.locator('.incoming-error')
  await expect(error).toBeVisible()
  await expect(error).toHaveAttribute('role', 'alert')
  await expect(error).toHaveText("Couldn't accept the call. Try again.")
  await expect(accept).toBeEnabled()
  await expect(decline).toBeEnabled()
  await expect(message).toBeEnabled()
  await expect(surface).not.toHaveAttribute('aria-busy', 'true')
  await expect(incoming).toBeVisible()

  await accept.click()
  await expect(incoming).toHaveCount(0)
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })
})

test('incoming call Message declines the call and opens the room chat without sending @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  const roomId = await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const room = await ctx.chat.createRoom('Lounge')
    return room.id
  })
  await receiveIncoming(page, {
    callId: 'call-message',
    roomId,
    roomName: 'Lounge',
    callerName: 'Alice Morgan',
    callerUserId: 'u-alice',
    mode: 'voice'
  })
  const incoming = page.locator('calls-incoming')
  await expect(incoming).toBeVisible()
  await incoming.locator('[data-testid="message"]').click()
  await expect(incoming).toHaveCount(0)
  await expect(page.locator('chat-thread-view')).toBeVisible()
  await expect(page.locator('chat-composer-bar textarea')).toHaveValue('')
  await expect(page.locator('.chat-msg')).toHaveCount(0)
  const state = await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return {
      route: ctx.router.getRoute(),
      entry: ctx.call.history().find((item) => item.callId === 'call-message') ?? null
    }
  })
  expect(state.route.detail).toBe('chat')
  expect(state.route.id).toBe(roomId)
  expect(state.entry?.status).toBe('declined')
})

test('incoming call auto-declines after the 30s timeout with a disabled timeout state @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  await page.clock.install()
  await receiveIncoming(page, {
    callId: 'call-timeout',
    roomId: 'room-timeout',
    roomName: 'Design Team',
    callerName: 'Alice Morgan',
    callerUserId: 'u-alice',
    mode: 'voice'
  })
  const incoming = page.locator('calls-incoming')
  const live = incoming.locator('[role="status"]')
  await expect(incoming).toBeVisible()
  await expect(live).toHaveText('Incoming voice call from Alice Morgan')
  await incoming.locator('[data-testid="accept"]').focus()
  await page.clock.runFor(30_000)
  await expect(incoming.locator('.incoming-screen')).toHaveAttribute('data-state', 'timeout')
  await expect.poll(() => incoming.locator('[role="dialog"]').evaluate((el) => document.activeElement === el)).toBe(true)
  await expect(incoming.locator('.incoming-status')).toHaveText('Auto-declined after 30s')
  await expect(incoming.locator('.incoming-status')).toHaveAttribute('data-visible', 'true')
  await expect(live).toHaveText('Auto-declined after 30s')
  for (const button of await incoming.locator('button[data-testid]').all()) {
    await expect(button).toBeDisabled()
  }
  const entry = await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return ctx.call.history().find((item) => item.callId === 'call-timeout') ?? null
  })
  expect(entry?.status).toBe('missed')
  await page.clock.runFor(1500)
  await expect(incoming).toHaveCount(0)
})

test('incoming call avatar requests are ignored and existing image hook remains @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  await receiveIncoming(page, {
    callId: 'call-avatar-check',
    roomId: 'room-avatar-check',
    roomName: 'Lounge',
    callerName: 'Alice Morgan',
    callerUserId: 'u-alice',
    mode: 'voice'
  })
  await expect(page.locator('calls-incoming')).toBeVisible()
  await expect(incomingAvatar(page)).toBeHidden()
  await expect(page.locator('calls-incoming .incoming-avatar__initials')).toHaveText('AM')
})

test('incoming call falls back to cached room metadata for group copy @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        id: 'room-group-cache',
        name: 'Design Team',
        member_count: 4,
        metadata_version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }])
    })
  })
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    await ctx.chat.listRooms()
  })
  await receiveIncoming(page, {
    callId: 'call-fallback',
    roomId: 'room-group-cache',
    roomName: 'Design Team',
    callerName: 'Alice',
    callerUserId: 'u-alice',
    mode: 'voice'
  })
  await expect(page.locator('calls-incoming [data-testid="incoming-caller"]')).toHaveText('Alice + 3 others')
})
