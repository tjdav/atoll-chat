import { expect, test } from '@playwright/test'
import { attachStrictApiGuard, BASE_URL, ensureOwnerSession, pageAuth } from './helpers.js'

test('owner boot hydrates /api/v1/users/me, unlocks core.admin in rail, and loads live admin endpoints', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Owner rail shows core.admin once /api/v1/users/me hydrates is_owner=true
  await expect(page.locator('[data-rail-id="core.admin"]')).toBeVisible()
  await page.locator('[data-rail-id="core.admin"]').click()
  await expect(page.locator('admin-list')).toBeVisible()
  await expect(page.locator('admin-detail .admin-detail__status')).toContainText('/api/v1/admin/config (live)')

  // Navigate to Invites and create a real SQLite registration invite
  await page.locator('admin-list [data-section="invites"]').click()
  await expect(page.locator('admin-detail .admin-detail__status')).toContainText('/api/v1/admin/invites (live)')
  await page.locator('[data-action="create-admin-invite"]').click()
  await expect(page.locator('admin-detail')).toContainText('Created invite:')

  // Check Audit Log and Key Transparency live endpoints
  await page.locator('admin-list [data-section="audit"]').click()
  await expect(page.locator('admin-detail .admin-detail__status')).toContainText('/api/v1/admin/audit (live)')
  await page.locator('admin-list [data-section="key-transparency"]').click()
  await expect(page.locator('admin-detail .admin-detail__status')).toContainText('/api/v1/admin/key-transparency (live)')

  guard.assertClean()
})

test('core.chat creates a room, persists a message to SQLite, and indexes shared URLs in core.links', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Create room via UI
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create')).toBeVisible()
  await page.locator('chat-room-create input').fill('E2E Live Room')
  await page.locator('chat-room-create button[type="submit"]').click()

  await expect(page.locator('chat-room-create')).toHaveCount(0)
  await expect(page).toHaveURL(/id=/)
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  // Send a message containing a URL via UI
  const composerInput = page.locator('chat-composer-bar input[type="text"]')
  await composerInput.fill('Live E2E spec: https://atoll.chat/e2e-live')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'https://atoll.chat/e2e-live' })).toBeVisible()

  // Verify message persisted to SQLite via GET /api/v1/rooms/{id}/messages
  const remoteMessages = await page.evaluate(async ({ roomId, headers }) => {
    const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, { headers })
    return res.json()
  }, { roomId, headers: await pageAuth(page) })
  expect((remoteMessages.messages ?? []).length).toBeGreaterThanOrEqual(1)

  // Verify core.links auto-indexed the shared URL
  await page.locator('[data-rail-id="core.links"]').click()
  await expect(page.locator('[data-link-url="https://atoll.chat/e2e-live"]')).toBeVisible()

  guard.assertClean()
})

test('core.profile PATCH /api/v1/users/me persists across reload and V2-209 probes live /api/v1/capabilities', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  await page.locator('[data-rail-id="core.settings"]').click()
  await expect(page.locator('settings-detail-view')).toBeVisible()

  // Edit profile via core.profile overlay -> PATCH /api/v1/users/me
  await page.locator('[data-action="edit-profile"]').click()
  await expect(page.locator('profile-edit-view')).toBeVisible()
  await page.locator('profile-edit-view input').fill('Owner Live')
  await page.locator('profile-edit-view button[type="submit"]').click()
  await expect(page.locator('profile-edit-view')).toHaveCount(0)
  await expect(page.locator('[data-profile-name="true"]')).toContainText('Owner Live')

  // Reload page and confirm encrypted_display persisted in SQLite via /api/v1/users/me
  await page.reload()
  await expect(page.locator('[data-profile-name="true"]')).toContainText('Owner Live')

  // Open V2-209 Server / Instance modal and validate live server origin
  await page.locator('[data-settings-section="instance"]').click()
  await page.locator('[data-action="switch-instance"]').click()
  await expect(page.locator('instance-select-modal')).toBeVisible()
  await page.locator('instance-select-modal input').fill(BASE_URL)
  await page.locator('instance-select-modal button[type="submit"]').click()
  await expect(page.locator('instance-select-modal')).toHaveCount(0)

  guard.assertClean()
})

test('core.hangouts and core.calls operate live against SQLite sessions and TURN endpoints', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Create a room first so roomId is a real SQLite room
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create input').fill('Voice Lounge')
  await page.locator('chat-room-create button[type="submit"]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0)
  await expect(page).toHaveURL(/id=/)
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  // Start a persistent voice hangout via chat.roomBanner slot
  await expect(page.locator('hangouts-strip-banner')).toBeVisible()
  await page.locator('[data-action="open-hangout"]').click()
  await expect(page.locator('hangouts-create-modal')).toBeVisible()
  await page.locator('hangouts-create-modal input').fill('Live Standup')
  await page.locator('hangouts-create-modal button[type="submit"]').click()
  await expect(page.locator('hangouts-full-view [data-hangout-title="true"]')).toHaveText('Live Standup')

  // Verify session exists in SQLite
  const remoteSessions = await page.evaluate(async ({ roomId, headers }) => {
    const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, { headers })
    return res.json()
  }, { roomId, headers: await pageAuth(page) })
  const sessionList = Array.isArray(remoteSessions) ? remoteSessions : (remoteSessions.sessions ?? [])
  expect(sessionList.length).toBeGreaterThanOrEqual(1)

  await page.locator('[data-action="leave-hangout"]').click()

  // Start and end a live call on the real SQLite room using TURN credentials
  await page.locator('[data-rail-id="core.calls"]').click()
  await page.locator('[data-action="start-call"]').click()
  await expect(page.locator('calls-pre-call-modal')).toBeVisible()
  await page.locator('calls-pre-call-modal input').fill(roomId)
  await page.locator('calls-pre-call-modal button[type="submit"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()

  guard.assertClean()
})

test('core.join deep-link redeems a real SQLite room invite via POST /api/v1/rooms/join', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page, { allow: ['/api/v1/invites/'] })

  // Create a room and generate a real SQLite room invite code
  const room = await page.evaluate(async (headers) => {
    const res = await fetch('/api/v1/rooms', { method: 'POST', headers, body: '{}' })
    return res.json()
  }, await pageAuth(page, { 'content-type': 'application/json' }))

  const invite = await page.evaluate(async ({ roomId, headers }) => {
    const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/invites`, {
      method: 'POST', headers, body: JSON.stringify({ max_uses: 5 })
    })
    return res.json()
  }, { roomId: room.id, headers: await pageAuth(page, { 'content-type': 'application/json' }) })
  expect(invite.code).toBeTruthy()

  // Visit core.join deep-link and submit Join -> POST /api/v1/rooms/join
  await page.goto(`/app/?rail=core.join&detail=join&id=${encodeURIComponent(invite.code)}`)
  await expect(page.locator('join-room-view')).toBeVisible()
  await expect(page.locator('join-room-view input')).toHaveValue(invite.code)
  await page.locator('[data-action="join-room"]').click()

  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.chat')
  expect(page.url()).toContain(`id=${room.id}`)

  guard.assertClean()
})
