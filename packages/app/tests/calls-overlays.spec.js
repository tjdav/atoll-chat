import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'

const CAPABILITIES = {
  version: '3.0.6',
  bots_enabled: true,
  capsules_enabled: true
}

const BOT_META = {
  botId: 'bot-1',
  capsuleId: 'cap-1',
  displayName: 'Magic Bot',
  handle: 'magic',
  status: 'active',
  activeVersion: '1.0.0',
  activeVersionId: 'ver-1',
  capabilities: ['manage_surfaces'],
  surfaces: [
    { id: 'main', kind: 'modal', scope: 'room', label: 'Magic' },
    { id: 'side', kind: 'detail', scope: 'room', label: 'Side panel' }
  ]
}

const GRANT = {
  id: 'grant-1',
  room_id: 'room',
  bot_id: 'bot-1',
  capsule_id: 'cap-1',
  capsule_name: 'Magic Bot',
  capsule_handle: 'magic',
  version: '1.0.0',
  status: 'active'
}

const createRoom = async (page, name) => {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  return page.evaluate(() => new URLSearchParams(location.search).get('id'))
}

test('in-call Apps lists room apps without leaving the call and closes back to it @calls @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-apps', participants: [] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(BOT_META)
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ grants: [GRANT] })
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/surfaces$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{
      surface_id: 'main',
      bot_id: 'bot-1',
      capsule_id: 'cap-1',
      scope_kind: 'room',
      sequence: 1
    }])
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/sessions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sessions: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/manifest$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      capsuleId: 'cap-1',
      version: '1.0.0',
      handle: 'magic',
      actions: [],
      ui: {
        componentTag: 'x-magic-tool',
        source: '<template><div class="magic-tool">Room tool</div></template>'
      }
    })
  }))
  await page.route(/\/api\/v1\/surfaces\/main\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))

  await openApp(page, '/app/')
  await createRoom(page, 'Apps Lounge')

  if (isMobile) {
    const backBtn = page.locator('[data-action="mobile-back"]')
    if (await backBtn.isVisible()) await backBtn.click()
    await page.locator('[data-action="rail-more"]').click()
    await page.locator('[data-rail-id="core.calls"]').click()
    await expect(page.locator('calls-history-view')).toBeVisible()
    await page.locator('[data-action="start-call"]').click()
  } else {
    await page.locator('[data-action="room-voice-call"]').click()
  }
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await expect(page.locator('calls-in-call .incall__primary .incall__control:not([hidden]) .incall__ctrl-label')).toHaveText(
    isMobile ? ['Mute', 'Speaker', 'Camera', 'Apps', 'Settings'] : ['Mute', 'Camera', 'Apps', 'Settings']
  )

  await page.locator('calls-in-call [data-action="open-call-apps"]').click()
  const apps = page.locator('calls-in-call-apps')
  await expect(apps).toBeVisible()
  const appsPanel = apps.locator('[data-testid="call-apps"]')
  await expect(appsPanel).toHaveAttribute('data-state', 'list')
  const appButton = apps.locator('button[data-surface-id="main"]')
  await expect(appButton).toContainText('Magic')
  await expect(apps.locator('button[data-surface-id="side"]')).toHaveCount(0)
  const floatingType = await apps.evaluate((el) => el.closest('.floating-surface')?.dataset.floatingType)
  expect(floatingType).toBe(isMobile ? 'sheet' : 'modal')
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()

  await appButton.click()
  const surfaceHost = apps.locator('capsule-surface-host')
  await expect(surfaceHost).toBeVisible()
  await expect(surfaceHost.locator('.magic-tool')).toContainText('Room tool')
  await expect(apps.locator('[data-action="call-apps-back"]')).toBeVisible()
  await surfaceHost.locator('.capsule-surface__close').click()
  await expect(apps.locator('button[data-surface-id="main"]')).toBeVisible()

  await apps.locator('[data-action="close-call-apps"]').click()
  await expect(apps).toHaveCount(0)
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await expect(page.locator('calls-in-call-view [data-call-timer="true"]')).toHaveText(/^\d{2}:\d{2}$/)
  await page.locator('[data-action="end-call"]').click()
})

test('in-call Apps surfaces a retryable load error and the empty state @calls', async ({ page }) => {
  let grantRequests = 0
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-apps-error', participants: [] })
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/bots$/, (route) => {
    grantRequests += 1
    if (grantRequests === 1) {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'temporary failure' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ grants: [] })
    })
  })

  await openApp(page, '/app/')
  await createRoom(page, 'Empty Apps Lounge')
  await page.locator('[data-action="room-voice-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()

  grantRequests = 0
  await page.locator('calls-in-call [data-action="open-call-apps"]').click()
  const apps = page.locator('calls-in-call-apps')
  const appsPanel = apps.locator('[data-testid="call-apps"]')
  await expect(appsPanel).toHaveAttribute('data-state', 'error')
  await expect(appsPanel.locator('[role="alert"]')).toBeVisible()
  await apps.locator('[data-action="call-apps-retry"]').click()
  await expect(appsPanel).toHaveAttribute('data-state', 'empty')
  await expect(appsPanel).toContainText('No apps are available in this room.')
  await apps.locator('[data-action="close-call-apps"]').click()
  await page.locator('[data-action="end-call"]').click()
})

test('call history persists across app reload and dedupes server history @calls', async ({ page }) => {
  let joinedCallId = null
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => {
    const match = route.request().url().match(/\/calls\/([^/]+)\/join/)
    joinedCallId = match ? decodeURIComponent(match[1]) : 'call-persist'
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ call_id: joinedCallId, participants: [] })
    })
  })

  await openApp(page, '/app/')
  await createRoom(page, 'Persist Lounge')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  await page.locator('[data-action="room-voice-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
  const rows = page.locator('calls-history-view .history-row')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Persist Lounge')
  expect(joinedCallId).toBeTruthy()

  const startedAt = new Date(Date.now() - 5000).toISOString()
  const endedAt = new Date().toISOString()
  await page.route(new RegExp(`/api/v1/rooms/${encodeURIComponent(roomId)}/calls$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{
      call_id: joinedCallId,
      room_id: roomId,
      initiator_id: 'user-test',
      started_at: startedAt,
      ended_at: endedAt,
      mode: 'voice',
      active: false
    }])
  }))

  await page.reload()
  await expect(page.locator('calls-history-view')).toBeVisible()
  await expect(page.locator('calls-history-view .history-row')).toHaveCount(1)
  await expect(page.locator('calls-history-view .history-row').first()).toContainText('Persist Lounge')
})
