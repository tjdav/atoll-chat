import { expect, test } from '@playwright/test'
import { attachStrictApiGuard, BASE_URL, backIfVisible, ensureOwnerSession, loginUser, pageAuth, readSessionToken, registerUser, waitForAppShell } from './helpers.js'
import { createFetchTransport, createTestCoreCryptoEngine } from '../helpers/corecrypto-node.js'
import {
  ensureKeyPackages,
  createEncryptedRoomGroup,
  addMemberByUserId,
  pollAndJoinWelcomes
} from '../../src/lib/crypto/mls-sync.js'

test('owner boot hydrates /api/v1/users/me, unlocks core.admin in rail, and loads live admin endpoints @admin @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Owner rail shows core.admin once /api/v1/users/me hydrates is_owner=true
  await expect(page.locator('[data-rail-id="core.admin"]')).toBeVisible()
  await page.locator('[data-rail-id="core.admin"]').click()
  await expect(page.locator('admin-list')).toBeVisible()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Instance configuration')
  await expect(page.locator('admin-detail [data-testid="admin-config"]')).toContainText('Moderation mode')
  await expect(page.locator('admin-detail util-empty-state')).toBeHidden()

  // Navigate to Invites and create a real SQLite registration invite
  await page.locator('admin-list [data-section="invites"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Invites')
  await expect(page.locator('admin-detail util-empty-state')).toBeHidden()
  await page.locator('[data-action="create-admin-invite"]').click()
  const createdInvite = page.locator('admin-detail [data-testid="admin-created-invite"]')
  await expect(createdInvite).toBeVisible()
  await expect(createdInvite).toContainText('New invite')
  const createdInput = createdInvite.locator('.invite-code input')
  await expect(createdInput).toHaveJSProperty('readOnly', true)
  const createdCode = await createdInput.inputValue()
  expect(createdCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
  await expect(page.locator('admin-detail util-empty-state')).toBeHidden()

  // Navigating away and back keeps the redeemable code visible in the list.
  await page.locator('admin-list [data-section="config"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Instance configuration')
  await page.locator('admin-list [data-section="invites"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Invites')
  const persistedInvite = page.locator(`admin-detail [data-testid="admin-invites"] [data-invite-code="${createdCode}"]`)
  await expect(persistedInvite).toBeVisible()
  await expect(persistedInvite.locator('.invite-code input')).toHaveValue(createdCode)

  // Revoke from the admin menu and confirm the row disappears.
  await persistedInvite.getByRole('button', { name: 'Revoke' }).click()
  await expect(persistedInvite.getByRole('alertdialog')).toContainText('Anyone with this code will no longer be able to register.')
  await persistedInvite.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(persistedInvite).toHaveCount(0)

  // Check Audit Log and Key Transparency live endpoints
  await page.locator('admin-list [data-section="audit"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Audit log')
  await expect(page.locator('admin-detail [data-testid="admin-audit"], admin-detail util-empty-state')).toBeVisible()
  await page.locator('admin-list [data-section="key-transparency"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Key transparency')
  await expect(page.locator('admin-detail [data-testid="admin-key-transparency"]')).toContainText('Log entries')
  await expect(page.locator('admin-detail pre')).toHaveCount(0)

  // Boot publishes this device's MLS key packages
  await expect.poll(async () => {
    const headers = await pageAuth(page)
    const body = await (await fetch(`${BASE_URL}/api/v1/keypackages/count`, { headers })).json()
    return Number(body.total ?? body.unconsumed_count ?? 0)
  }, { timeout: 15_000 }).toBeGreaterThan(0)

  guard.assertClean()
})

test('a sent message persists to SQLite and its shared URL is indexed by core.links @chat @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Create room via UI
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('E2E Live Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()

  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page).toHaveURL(/id=/)
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  // Send a message containing a URL via UI
  const composerInput = page.locator('chat-composer-bar textarea')
  await composerInput.fill('Live E2E spec: https://atoll.chat/e2e-live')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'https://atoll.chat/e2e-live' })).toBeVisible()

  // Verify message persisted to SQLite via GET /api/v1/rooms/{id}/messages
  // (the bubble renders optimistically, so poll until the POST lands)
  await expect.poll(async () => {
    const remoteMessages = await page.evaluate(async ({ roomId, headers }) => {
      const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, { headers })
      return res.json()
    }, { roomId, headers: await pageAuth(page) })
    return (remoteMessages.messages ?? []).length
  }, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)

  // Verify core.links auto-indexed the shared URL
  await page.locator('[data-rail-id="core.links"]').click()
  await expect(page.locator('[data-link-url="https://atoll.chat/e2e-live"]')).toBeVisible()

  guard.assertClean()
})

test('core.profile PATCH /api/v1/users/me persists across reload and V2-209 opens island/custom server tabs @settings @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  await page.locator('[data-rail-id="core.settings"]').click()
  await expect(page.locator('settings-detail-view')).toBeVisible()

  // Edit profile via the hero avatar -> PATCH /api/v1/users/me
  await page.locator('[data-action="edit-avatar"]').click()
  await expect(page.getByRole('region', { name: 'Profile' })).toBeVisible()
  await expect(page.locator('profile-edit-view [data-action="choose-avatar"]')).toBeFocused()
  await expect(page.locator('profile-edit-view ui-modal[role="dialog"]')).toHaveCount(0)
  await page.locator('profile-edit-view form input').fill('Owner Live')

  // Upload a real 256x256 avatar through the crop + C2SP attachment flow.
  const avatarBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    context.fillStyle = '#7c3aed'
    context.fillRect(0, 0, 256, 256)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })
  await page.locator('profile-edit-view input[type="file"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(avatarBytes)
  })
  await page.locator('profile-edit-view [data-action="apply-avatar-crop"]').click()
  await expect(page.locator('profile-edit-view ui-avatar img')).toHaveAttribute('src', /^blob:/, { timeout: 20_000 })
  await page.locator('profile-edit-view [data-modal-confirm]').click()
  await expect(page.locator('profile-edit-view')).toHaveCount(0)
  await expect(page.locator('[data-profile-name="true"]')).toContainText('Owner Live')
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar img')).toHaveAttribute('src', /^blob:/, { timeout: 20_000 })
  await expect(page.locator('[data-testid="rail-avatar"] img')).toHaveAttribute('src', /^blob:/, { timeout: 20_000 })

  // Reload page and confirm the encrypted display name, avatar_file_id, and
  // encrypted attachment manifest all persist and re-decrypt via /users/me.
  await page.reload()
  await expect(page.locator('[data-profile-name="true"]')).toContainText('Owner Live')
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar img')).toHaveAttribute('src', /^blob:/, { timeout: 20_000 })

  // Removing the avatar clears the explicit server field and falls back to initials.
  await page.locator('[data-action="edit-display-name"]').click()
  await expect(page.locator('profile-edit-view form input')).toBeFocused()
  await page.locator('profile-edit-view [data-action="remove-avatar"]').click()
  await page.locator('profile-edit-view [data-modal-confirm]').click()
  await expect(page.locator('profile-edit-view')).toHaveCount(0)
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar img')).toBeHidden()
  await page.reload()
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar img')).toBeHidden()
  const me = await page.evaluate(async (headers) => {
    const res = await fetch('/api/v1/users/me', { headers })
    return res.json()
  }, await pageAuth(page))
  expect(me.avatar_file_id).toBeNull()

  // Open V2-209 Server / Instance modal and verify island/custom tabs
  await page.locator('[data-settings-section="instance"]').click()
  await page.locator('[data-action="switch-instance"]').click()
  await expect(page.locator('instance-select-modal ui-modal [role="dialog"]')).toBeVisible()
  await expect(page.locator('instance-select-modal [data-instance-mode="island"]')).toHaveAttribute('aria-selected', 'true')
  await page.locator('instance-select-modal [data-instance-mode="custom"]').click()
  await expect(page.locator('instance-select-modal [data-instance-input="custom"]')).toBeVisible()
  await page.locator('instance-select-modal .ui-modal__actions [data-modal-cancel]').click()
  await expect(page.locator('instance-select-modal')).toHaveCount(0)

  guard.assertClean()
})

test('hangout sessions and call signaling work against SQLite and TURN @calls @sessions @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Create a room first so roomId is a real SQLite room
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Voice Lounge')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page).toHaveURL(/id=/)
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  // Initially no sessions: banner hidden; open room Sessions sheet via headphones button in chat header
  await expect(page.locator('hangouts-strip-banner .session-banner')).toBeHidden()
  await page.locator('[data-action="open-sessions"]').click()
  await expect(page.locator('hangouts-list-view')).toBeVisible()
  await page.locator('hangouts-list-view [data-action="create-hangout"]').click()

  await expect(page.locator('hangouts-create-modal ui-modal [role="dialog"]')).toBeVisible()
  await expect(page.locator('hangouts-create-modal .session-disclosure__summary')).toHaveText('How this works')
  await page.locator('hangouts-create-modal input[name="name"]').fill('Live Standup')
  await page.locator('hangouts-create-modal [data-modal-confirm]').click()

  // Active teal in-session bar appears directly below room header; expand to dark full-screen view
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()
  await expect(page.locator('hangouts-strip-banner .c-session-bar__name')).toHaveText('Live Standup')
  await page.locator('hangouts-strip-banner [data-action="expand-session"]').click()
  await expect(page.locator('hangouts-full-view [data-hangout-title="true"]')).toHaveText('Live Standup')

  // Editing the session PATCHes its encrypted metadata and the title updates.
  await page.locator('hangouts-full-view [data-action="edit-session"]').click()
  const editModal = page.locator('hangouts-create-modal')
  await expect(editModal.locator('ui-modal [role="dialog"]')).toBeVisible()
  await expect(editModal.locator('[data-modal-confirm]')).toHaveText('Save')
  await expect(editModal.locator('input[name="name"]')).toHaveValue('Live Standup')
  await editModal.locator('input[name="name"]').fill('Live Standup Edited')
  await editModal.locator('[data-modal-confirm]').click()
  await expect(editModal).toHaveCount(0)
  await expect(page.locator('hangouts-full-view [data-hangout-title="true"]')).toHaveText('Live Standup Edited')

  // Verify session exists in SQLite
  const remoteSessions = await page.evaluate(async ({ roomId, headers }) => {
    const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, { headers })
    return res.json()
  }, { roomId, headers: await pageAuth(page) })
  const sessionList = Array.isArray(remoteSessions) ? remoteSessions : (remoteSessions.sessions ?? [])
  expect(sessionList.length).toBeGreaterThanOrEqual(1)

  // Leave removes occupancy but preserves the persistent hangout in the passive strip & SQLite
  await page.locator('hangouts-full-view [data-action="leave-hangout"]').click()
  await expect(page.locator('hangouts-strip-banner .session-strip')).toBeVisible()
  await expect(page.locator('hangouts-strip-banner .session-strip')).toContainText('Live Standup Edited')
  await expect(page.locator('hangouts-strip-banner .session-strip [data-action="join-session"]')).toBeVisible()

  // Start a live call directly from the chat room headerActions slot against real SQLite + TURN
  await page.locator('[data-action="room-voice-call"]').click()
  await expect(page.getByRole('dialog', { name: 'Start a call' })).toBeVisible()
  await expect(page.locator('[data-action="precall-mic"]')).toBeVisible()
  await expect(page.locator('[data-action="precall-camera"]')).toBeVisible()
  await expect(page.locator('[data-action="precall-speaker"]')).toBeVisible()
  const callDialog = page.getByRole('dialog', { name: 'Start a call' })
  await callDialog.locator(`[data-room-id="${roomId}"]`).click()
  await page.getByRole('dialog', { name: 'Start a call' }).locator('[data-modal-confirm]').click()

  // Verify dark in-call stage, live MM:SS timer, Mute/Speaker controls, and Minimize -> floating PiP -> Expand
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await expect(page.locator('calls-in-call-view [data-call-timer="true"]')).toHaveText(/^\d{2}:\d{2}$/)
  await page.locator('[data-action="toggle-mute"]').click()
  await expect(page.locator('[data-call-muted="true"]')).toBeVisible()
  await page.locator('[data-action="toggle-speaker"]').click()

  await page.locator('[data-action="minimize-call"]').click()
  await expect(page.locator('calls-pip-banner [data-pip-active="true"] .pip-window')).toBeVisible()
  await page.locator('[data-action="pip-expand"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()

  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  await expect(page.locator('calls-history-view .history-row')).toHaveCount(1)

  // The room's server-side history is merged when the calls route is
  // room-scoped: after a reload the in-memory list is empty, so the row
  // below can only come from GET /rooms/:id/calls.
  await page.goto(`/app/?rail=core.calls&list=calls&detail=call&id=${encodeURIComponent(roomId)}`)
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  await expect(page.locator('calls-history-view .history-row')).toHaveCount(1)

  guard.assertClean()
})

test('core.join deep-link redeems a real SQLite room invite via POST /api/v1/rooms/join @chat @slow @responsive', async ({ page }) => {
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
  await expect(page.locator('join-room-view input[type="text"]')).toHaveValue(invite.code)
  await page.getByRole('dialog', { name: 'Join room' }).locator('[data-modal-confirm]').click()

  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.chat')
  expect(page.url()).toContain(`id=${room.id}`)

  guard.assertClean()
})

test('2-client RFC 9420 MLS KeyPackage, Welcome, Commit, and encrypted message round-trip against SQLite @chat @slow @critical', async ({ page, browser }) => {
  await ensureOwnerSession(page)
  const aliceToken = await readSessionToken(page)
  const aliceHeaders = { authorization: `Bearer ${aliceToken}`, 'content-type': 'application/json' }

  const aliceMe = await (await fetch(`${BASE_URL}/api/v1/users/me`, { headers: aliceHeaders })).json()
  const aliceDevices = await (await fetch(`${BASE_URL}/api/v1/users/me/devices`, { headers: aliceHeaders })).json()
  const aliceClientId = aliceDevices.devices[0].client_id

  // 1. Alice creates a registration invite and Bob registers in a second browser context
  const regInvite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({ max_uses: 1, expires_in_hours: 24 })
  })).json()
  expect(regInvite.code).toBeTruthy()

  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  const bobUsername = `e2e-bob-${Date.now()}`
  await registerUser(bobPage, bobUsername, 'correct horse battery staple', regInvite.code)
  await loginUser(bobPage, bobUsername, 'correct horse battery staple')
  const bobToken = await readSessionToken(bobPage)
  expect(bobToken).toBeTruthy()
  const bobHeaders = { authorization: `Bearer ${bobToken}`, 'content-type': 'application/json' }
  const bobMe = await (await fetch(`${BASE_URL}/api/v1/users/me`, { headers: bobHeaders })).json()
  const bobDevices = await (await fetch(`${BASE_URL}/api/v1/users/me/devices`, { headers: bobHeaders })).json()
  const bobClientId = bobDevices.devices[0].client_id

  // Verify Bob is NOT an admin (core.admin hidden and route-guarded)
  await bobPage.goto('/app/?rail=core.admin&list=admin&detail=admin-section')
  await expect(bobPage.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.chat')
  await expect(bobPage.locator('[data-rail-id="core.admin"]')).toHaveCount(0)

  // 2. Run real CoreCrypto 2-client KeyPackage -> Welcome -> Commit -> Encrypt/Decrypt against live SQLite
  const liveFetch = (path, opts) => fetch(`${BASE_URL}${path}`, opts)
  const aliceMls = await createTestCoreCryptoEngine({
    userId: aliceMe.id,
    clientId: aliceClientId,
    transport: createFetchTransport({ fetchFn: liveFetch, token: aliceToken, clientId: aliceClientId })
  })
  const bobMls = await createTestCoreCryptoEngine({
    userId: bobMe.id,
    clientId: bobClientId,
    transport: createFetchTransport({ fetchFn: liveFetch, token: bobToken, clientId: bobClientId })
  })

  const uploaded = await ensureKeyPackages({
    mls: bobMls,
    userId: bobMe.id,
    clientId: bobClientId,
    token: bobToken,
    minCount: 2,
    fetchFn: liveFetch
  })
  expect(uploaded.uploaded).toBeGreaterThanOrEqual(2)

  const room = await (await fetch(`${BASE_URL}/api/v1/rooms`, {
    method: 'POST',
    headers: aliceHeaders,
    body: '{}'
  })).json()

  await createEncryptedRoomGroup({ mls: aliceMls, roomId: room.id, userId: aliceMe.id })
  const added = await addMemberByUserId({
    mls: aliceMls,
    roomId: room.id,
    targetUserId: bobMe.id,
    clientId: aliceClientId,
    token: aliceToken,
    fetchFn: liveFetch
  })
  expect(added.epoch).toBe(1)

  const joined = await pollAndJoinWelcomes({
    mls: bobMls,
    token: bobToken,
    clientId: bobClientId,
    fetchFn: liveFetch
  })
  expect(joined.some((j) => j.roomId === room.id)).toBe(true)

  // 3. Alice encrypts an MLS application message, posts to SQLite, and Bob fetches + decrypts it
  const sealed = await aliceMls.encryptMessage(room.id, 'End-to-end MLS verified on SQLite!')
  const postRes = await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(room.id)}/messages`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({
      sender_client_id: aliceClientId,
      epoch: sealed.epoch,
      content_type: 'application',
      ciphertext: sealed.ciphertext
    })
  })
  expect(postRes.status).toBe(201)
  const posted = await postRes.json()

  const ctRes = await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(room.id)}/messages/${encodeURIComponent(posted.message_id)}/ciphertext`, {
    headers: bobHeaders
  })
  expect(ctRes.status).toBe(200)
  const ctBody = await ctRes.json()
  const decrypted = await bobMls.decryptMessage(room.id, ctBody.ciphertext)
  expect(decrypted.plaintext).toBe('End-to-end MLS verified on SQLite!')

  await bobContext.close()
})

test('member verification opens the safety number modal @security @slow', async ({ page }) => {
  await ensureOwnerSession(page)

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Verify Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Verify Room')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))

  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=room-members`)
  const verify = page.locator('[data-action="verify-member"]').first()
  await expect(verify).toBeVisible()
  await verify.click()

  const digits = page.locator('[data-testid="safety-digits"]')
  await expect(digits).toBeVisible()
  await expect(digits).toContainText(/\d{5}/)
  await expect(page.locator('[data-testid="kt-status"]')).toBeVisible()

  // Adding an unknown username goes through OPRF + /users/lookup and reports the failure
  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=room-members`)
  await page.locator('[data-testid="add-member-input"]').fill(`no-such-user-${Date.now()}`)
  await page.locator('[data-testid="add-member"]').click()
  await expect(page.locator('chat-room-members-modal [data-testid="status"]')).toContainText(/lookup failed|not found/i, { timeout: 15_000 })
})

test('a member added by username joins the MLS group and exchanges messages @chat @slow', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await ensureOwnerSession(page)
  const aliceHeaders = { ...(await pageAuth(page)), 'content-type': 'application/json' }

  // Alice creates a room (MLS group + RMK).
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Two User Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Two User Room')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))

  // Bob registers in a second browser context.
  const invite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({ max_uses: 1, expires_in_hours: 24 })
  })).json()
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  const bobUsername = `e2e-bob-${Date.now()}`
  const bobPassword = 'correct horse battery staple'
  try {
    await registerUser(bobPage, bobUsername, bobPassword, invite.code)
    await loginUser(bobPage, bobUsername, bobPassword)
    await waitForAppShell(bobPage)

    // Bob's device publishes key packages at boot.
    await expect.poll(async () => {
      const headers = await pageAuth(bobPage)
      const body = await (await fetch(`${BASE_URL}/api/v1/keypackages/count`, { headers })).json()
      return Number(body.total ?? 0)
    }, { timeout: 20_000 }).toBeGreaterThan(0)

    // Alice adds Bob by username without leaving the SPA.
    await page.locator('[data-action="room-settings"]').click()
    await page.locator('[data-action="open-room-members"]').click()
    await page.locator('[data-testid="add-member-input"]').fill(bobUsername)
    await page.locator('[data-testid="add-member"]').click()
    await expect(page.locator('chat-room-members-modal [data-testid="status"]'))
      .toContainText(`Added ${bobUsername}`, { timeout: 30_000 })

    // Bob processes the welcome at boot (the app polls welcomes on boot;
    // a periodic poll / mls.welcome_ready handler is still a product gap).
    await bobPage.reload()
    await waitForAppShell(bobPage)
    await expect.poll(async () => {
      const headers = await pageAuth(bobPage)
      const body = await (await fetch(`${BASE_URL}/api/v1/welcomes`, { headers })).json()
      return (body.welcomes ?? []).length
    }, { timeout: 20_000 }).toBe(0)

    // The welcome triggers a room history + room-key sync before the room is
    // opened, so Bob's conversation list shows the real encrypted room name.
    await expect(bobPage.locator('chat-room-list button', { hasText: 'Two User Room' })).toBeVisible({ timeout: 20_000 })

    await bobPage.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
    await waitForAppShell(bobPage)
    await expect(bobPage.locator('chat-thread-view')).toBeVisible()

    const bobComposer = bobPage.locator('chat-composer-bar textarea')
    await bobComposer.fill('hello from bob')
    await bobComposer.press('Enter')
    await expect(bobPage.locator('.chat-msg', { hasText: 'hello from bob' })).toBeVisible()

    // The MLS-encrypted message reached the server.
    await expect.poll(async () => {
      const headers = await pageAuth(bobPage)
      const body = await (await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, { headers })).json()
      const messages = Array.isArray(body) ? body : (body.messages ?? [])
      return messages.filter((message) => message.content_type === 'application').length
    }, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)

    // V2-47b/V2-47d: Bob is a plain member, so owner-only settings never
    // render, while per-room privacy remains available to everyone.
    await bobPage.locator('[data-action="room-settings"]').click()
    const bobSettings = bobPage.getByRole('dialog', { name: 'Room settings' })
    await expect(bobSettings).toBeVisible()
    await expect(bobSettings.locator('[data-room-page="retention"]')).toBeHidden()
    await expect(bobSettings).toContainText('Only the room owner')
    await bobSettings.locator('[data-room-page="privacy"]').click()
    const bobPrivacy = bobPage.locator('chat-room-settings-modal .room-subpage-layer')
    await expect(bobPrivacy.locator('[data-action="room-read-receipts"]')).toBeVisible()
    await bobPrivacy.getByRole('button', { name: 'Back' }).click()
    await bobPage.keyboard.press('Escape')

    // Alice applies a retention change, then kicks Bob from the member list.
    const aliceMembers = page.getByRole('region', { name: 'Room members' })
    await expect(aliceMembers).toBeVisible()
    await aliceMembers.getByRole('button', { name: 'Back' }).click()
    await expect(aliceMembers).toHaveCount(0)
    const aliceSettings = page.getByRole('dialog', { name: 'Room settings' })
    await expect(aliceSettings).toBeVisible()
    await aliceSettings.locator('[data-room-page="retention"]').click()
    const retentionPage = page.locator('chat-room-settings-modal .room-subpage-layer')
    await expect(retentionPage.locator('[data-action="save-retention"]')).toBeVisible()
    await retentionPage.locator('select[name="retentionDays"]').selectOption('30')
    await retentionPage.locator('[data-action="save-retention"]').click()
    await expect(retentionPage).toContainText('Retention updated to 30 days')
    await retentionPage.getByRole('button', { name: 'Back' }).click()
    await aliceSettings.getByRole('button', { name: 'Done' }).click()
    await expect.poll(async () => {
      const res = await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(roomId)}`, {
        headers: aliceHeaders
      })
      const body = await res.json()
      return body.retention_days
    }, { timeout: 10_000 }).toBe(30)

    await page.locator('[data-action="room-settings"]').click()
    await page.locator('[data-action="open-room-members"]').click()
    const membersDialog = page.getByRole('region', { name: 'Room members' })
    await expect(membersDialog).toBeVisible()
    const bobMe = await (await fetch(`${BASE_URL}/api/v1/users/me`, { headers: await pageAuth(bobPage) })).json()
    const bobRow = membersDialog.locator('.member-row', {
      has: page.locator(`[data-user-id="${bobMe.id}"]`)
    })
    await expect(bobRow).toHaveCount(1)
    await bobRow.locator('[data-action="member-actions"]').click()
    await bobRow.locator('[data-action="kick-member"]').click()
    await bobRow.locator('[data-action="confirm-kick"]').click()
    await expect(membersDialog.locator('[data-testid="status"]')).toContainText(/Removed/i)

    // The server revoked Bob's room access immediately.
    await expect.poll(async () => {
      const res = await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
        headers: await pageAuth(bobPage)
      })
      return res.status
    }, { timeout: 15_000 }).toBeGreaterThanOrEqual(400)

    // On Bob's next boot the authoritative room list no longer contains the
    // room: it is hidden (local history kept) instead of lingering forever.
    await bobPage.reload()
    await waitForAppShell(bobPage)
    await bobPage.goto('/app/?rail=core.chat&list=chats&detail=chat')
    await waitForAppShell(bobPage)
    await expect(bobPage.locator(`[data-room-id="${roomId}"]`)).toHaveCount(0)
  } finally {
    await bobContext.close()
  }
})

test('settings persist across a reload @settings @slow @responsive', async ({ page }) => {
  await ensureOwnerSession(page)
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=chats')

  const switchOf = (locator) => locator.locator('[role="switch"]')
  const toggle = page.locator('[data-setting-key="enterToSend"]')
  await expect(toggle).toBeVisible()
  const before = (await switchOf(toggle).getAttribute('aria-checked')) === 'true'
  await toggle.click()
  await expect(switchOf(toggle)).toHaveAttribute('aria-checked', String(!before))
  await page.waitForTimeout(500)

  await page.reload()
  await expect(switchOf(page.locator('[data-setting-key="enterToSend"]'))).toHaveAttribute('aria-checked', String(!before))

  // Another section persists through the encrypted preferences store too.
  // On mobile the section detail replaced the list, so go back first.
  await backIfVisible(page)
  await page.locator('[data-settings-section="media"]').click()
  const quality = page.locator('select[data-setting-key="transcodeQuality"]')
  await expect(quality).toBeVisible()
  const qualityBefore = await quality.inputValue()
  await quality.selectOption('small')
  await page.waitForTimeout(500)
  await page.reload()
  await expect(page.locator('select[data-setting-key="transcodeQuality"]')).toHaveValue('small')

  // Leave the shared owner's preferences as this test found them so later
  // enter-to-send flows start from their expected default.
  await quality.selectOption(qualityBefore)
  await backIfVisible(page)
  await page.locator('[data-settings-section="chats"]').click()
  const restored = page.locator('[data-setting-key="enterToSend"]')
  if (((await switchOf(restored).getAttribute('aria-checked')) === 'true') !== before) await restored.click()
  await expect(switchOf(restored)).toHaveAttribute('aria-checked', String(before))
  await page.waitForTimeout(500)
})
