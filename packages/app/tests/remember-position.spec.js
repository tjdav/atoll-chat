import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'

const mockUser = (target) => target.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ id: 'user-test' })
}))

const createRoom = async (page, name) => {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
}

const routeSnapshot = (page) => page.evaluate(() => {
  try {
    return JSON.parse(localStorage.getItem('atoll_navigation_v1') || 'null')
  } catch {
    return null
  }
})

test('last room route restores after a cold app launch @chat @responsive', async ({ page }) => {
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'Remember Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Remember Room')
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id).toBeTruthy()
  const savedId = (await routeSnapshot(page)).route.id

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('chat-room-header h2')).toHaveText('Remember Room')
  await expect.poll(() => new URL(page.url()).searchParams.get('id')).toBe(savedId)
})

test('returning to the chat list stays there after cold launch @chat @responsive', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile Back is the deliberate chat-list exit')
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'List Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('List Room')
  await page.locator('[data-action="mobile-back"]').click()
  await expect(page.locator('[data-testid="surface-host"]')).toHaveAttribute('data-mobile-view', 'list')
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id ?? null).toBeNull()

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('[data-testid="surface-host"]')).toHaveAttribute('data-mobile-view', 'list')
  await expect(page.locator('chat-room-list')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBeNull()
})

test('explicit route wins over saved navigation memory @chat', async ({ page }) => {
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'First Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('First Room')
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id).toBeTruthy()
  const firstRoomId = (await routeSnapshot(page)).route.id
  await createRoom(page, 'Second Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Second Room')
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id).not.toBe(firstRoomId)

  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(firstRoomId)}`)
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('chat-room-header h2')).toHaveText('First Room')
  await expect.poll(() => new URL(page.url()).searchParams.get('id')).toBe(firstRoomId)
})

test('missing saved room falls back to the chat list @chat', async ({ page }) => {
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'Gone Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Gone Room')
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id).toBeTruthy()
  const roomId = (await routeSnapshot(page)).route.id
  await page.evaluate(async (id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const sqlite = await ctx.storage.openSqlite('user-test')
    await sqlite.repos.rooms.remove(id)
  }, roomId)

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('chat-room-list')).toBeVisible()
  await expect.poll(() => new URL(page.url()).searchParams.get('id')).toBeNull()
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id ?? null).toBeNull()
})

test('saved route from a different account is ignored @chat', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_navigation_v1', JSON.stringify({
      version: 1,
      owner: { userId: 'other-user', instance: location.origin },
      route: { rail: 'core.chat', list: 'chats', detail: 'chat', id: 'stale-room', params: {} },
      scroll: {}
    }))
  })
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('chat-room-list')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBeNull()
  await expect.poll(async () => (await routeSnapshot(page))?.owner?.userId).toBe('user-test')
})

test('logout clears saved navigation memory @chat @auth', async ({ page }) => {
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'Private Room')
  await expect.poll(async () => (await routeSnapshot(page))?.route?.id).toBeTruthy()
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    await ctx.auth.logout()
  })
  await expect.poll(() => page.evaluate(() => localStorage.getItem('atoll_navigation_v1'))).toBeNull()
})

test('active call screens restore to Calls history instead @calls', async ({ page }) => {
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({ rail: 'core.calls', list: 'calls', detail: 'call', id: 'call-live' })
  })
  await expect.poll(async () => (await routeSnapshot(page))?.route).toMatchObject({
    rail: 'core.calls',
    list: 'calls',
    detail: 'call',
    id: null
  })

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('calls-history-view')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBeNull()
  await expect.poll(async () => (await routeSnapshot(page))?.route?.rail).toBe('core.calls')
})

test('chat scroll anchor and loaded page depth restore after cold launch @chat', async ({ page }) => {
  test.slow()
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'Scroll Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Scroll Room')
  const roomId = await page.evaluate(() => document.querySelector('surface-host')?._resolvedClientContext?.router?.getRoute?.().id)
  expect(roomId).toBeTruthy()
  await page.evaluate(async (id) => {
    const chat = document.querySelector('surface-host')._resolvedClientContext.chat
    for (let index = 0; index < 70; index += 1) {
      await chat.enqueueMessage(id, `scroll message ${index}`)
    }
  }, roomId)
  await expect(page.locator('chat-thread-view .chat-msg-row', { hasText: 'scroll message 69' })).toBeVisible({ timeout: 20_000 })
  const loadOlder = page.locator('chat-thread-view list-page-control button')
  await loadOlder.focus()
  await loadOlder.press('Enter')
  await expect(page.locator('chat-thread-view .chat-msg-row', { hasText: 'scroll message 0' })).toBeVisible({ timeout: 20_000 })
  const beforeAnchor = (await routeSnapshot(page))?.scroll?.detail?.anchorMessageId
  await page.evaluate(async (id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const messages = await ctx.chat.listMessages(id)
    const target = messages.find((message) => message.plaintext === 'scroll message 5')
    const scroller = document.querySelector('.chat-thread__messages')
    const bubble = scroller.querySelector(`[data-message-id="${CSS.escape(target.id)}"]`)
    const row = bubble.closest('.chat-msg-row')
    const scrollerRect = scroller.getBoundingClientRect()
    scroller.scrollTop += row.getBoundingClientRect().top - scrollerRect.top - 120
    scroller.dispatchEvent(new Event('scroll'))
  }, roomId)
  await expect.poll(async () => (await routeSnapshot(page))?.scroll?.detail?.anchorMessageId).not.toBe(beforeAnchor)
  await page.waitForTimeout(200)
  const saved = (await routeSnapshot(page)).scroll.detail
  expect(saved).toMatchObject({ type: 'chat', atBottom: false, pageSize: 100 })
  expect(saved.anchorMessageId).toBeTruthy()

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(page.locator('chat-room-header h2')).toHaveText('Scroll Room')
  await expect.poll(async () => page.evaluate(({ id, offset }) => {
    const scroller = document.querySelector('.chat-thread__messages')
    const bubble = scroller?.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
    const row = bubble?.closest('.chat-msg-row')
    if (!scroller || !row) return null
    const current = Math.round(row.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
    return {
      pageSize: Number(scroller.dataset.chatPageSize || 0),
      width: scroller.scrollHeight > scroller.clientHeight + 1,
      nearAnchor: Math.abs(current - offset) <= 2
    }
  }, { id: saved.anchorMessageId, offset: saved.anchorOffset })).toMatchObject({ width: true, pageSize: 100, nearAnchor: true })
})

test('chat pinned to newest restores with messages received while away @chat', async ({ page, context }) => {
  test.slow()
  await mockUser(context)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await createRoom(page, 'Bottom Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Bottom Room')
  const roomId = await page.evaluate(() => document.querySelector('surface-host')?._resolvedClientContext?.router?.getRoute?.().id)
  await page.evaluate(async (id) => {
    const chat = document.querySelector('surface-host')._resolvedClientContext.chat
    await chat.enqueueMessage(id, 'before leaving')
  }, roomId)
  await expect(page.locator('chat-thread-view .chat-msg-row', { hasText: 'before leaving' })).toBeVisible()
  await expect.poll(async () => (await routeSnapshot(page))?.scroll?.detail?.atBottom).toBe(true)

  await page.close()

  const writer = await context.newPage()
  await openApp(writer, '/app/')
  await expect(writer.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(writer.locator('chat-room-header h2')).toHaveText('Bottom Room')
  await writer.evaluate(async (id) => {
    const chat = document.querySelector('surface-host')._resolvedClientContext.chat
    await chat.enqueueMessage(id, 'arrived while away')
  }, roomId)
  await expect(writer.locator('chat-thread-view .chat-msg-row', { hasText: 'arrived while away' })).toBeVisible()
  await expect.poll(async () => (await routeSnapshot(writer))?.scroll?.detail?.atBottom).toBe(true)
  await writer.close()

  const reopened = await context.newPage()
  await openApp(reopened, '/app/')
  await expect(reopened.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await expect(reopened.locator('chat-room-header h2')).toHaveText('Bottom Room')
  await expect(reopened.locator('chat-thread-view .chat-msg-row', { hasText: 'arrived while away' })).toBeVisible()
  await expect.poll(() => reopened.locator('.chat-thread__messages').evaluate((scroller) => (
    scroller.scrollHeight <= scroller.clientHeight + 8 ||
    scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8
  ))).toBe(true)
})

test('scroll position restores for a settings page after cold launch @settings @responsive', async ({ page }) => {
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: viewport.width, height: 480 })
  const isCompact = viewport.width < 768
  await mockUser(page)
  await openApp(page, '/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await page.evaluate((compact) => {
    const ctx = document.querySelector('surface-host')?._resolvedClientContext
    ctx?.router?.navigate(compact
      ? { rail: 'core.settings', list: 'settings', detail: null, id: null }
      : { rail: 'core.settings', list: 'settings', detail: 'settings-section', id: 'appearance' })
  }, isCompact)
  const scroller = page.locator('surface-host .surface-host__list .ui-panel__body').first()
  await expect(scroller).toBeVisible()
  await expect.poll(async () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100)
  await scroller.hover()
  await page.mouse.wheel(0, 240)
  await expect.poll(async () => (await routeSnapshot(page))?.scroll?.list?.top).toBeGreaterThan(100)
  await page.waitForTimeout(150)
  const saved = (await routeSnapshot(page)).scroll.list
  expect(saved.type).toBe('item')
  expect(saved.attr).toBe('data-settings-section')
  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  if (isCompact) await expect(page.locator('settings-nav-list')).toBeVisible()
  else await expect(page.locator('settings-detail-view')).toBeVisible()
  await expect.poll(async () => page.evaluate(({ attr, value, offset }) => {
    const pane = document.querySelector('surface-host .surface-host__list')
    const scroller = pane?.querySelector('.ui-panel__body')
    const el = scroller?.querySelector(`[${attr}="${value}"]`)
    if (!scroller || !el) return null
    return Math.round(el.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
  }, { attr: saved.attr, value: saved.value, offset: saved.offset })).toBe(saved.offset)
})
