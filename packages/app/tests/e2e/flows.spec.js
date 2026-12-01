import { expect, test } from '@playwright/test'
import { encryptAttachment } from '../../src/lib/c2sp.js'
import { attachStrictApiGuard, ensureOwnerSession, pageAuth } from './helpers.js'

test('registration / login completes real OPAQUE against Rust + SQLite and enters the app', async ({ page }) => {
  await ensureOwnerSession(page)
  const token = await page.evaluate(() => localStorage.getItem('atoll_session_token'))
  expect(token).toBeTruthy()
})

test('human username OPRF registration, real recovery-code confirmation, and live account recovery', async ({ page }) => {
  await ensureOwnerSession(page)
  // Create a real server invite as owner so a second human user can register
  const invite = await page.evaluate(async (headers) => {
    const res = await fetch('/api/v1/admin/invites', {
      method: 'POST',
      headers,
      body: JSON.stringify({ max_uses: 1 })
    })
    return res.json()
  }, await pageAuth(page, { 'content-type': 'application/json' }))
  expect(invite.code).toBeTruthy()

  // Clear owner session to register as a fresh human user
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  const humanUser = `human-${Date.now()}`
  await page.goto(`/register/?invite=${encodeURIComponent(invite.code)}`)
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  await expect(page.locator('input[name="invite"]')).toHaveValue(invite.code)
  await page.locator('input[name="username"]').fill(humanUser)
  await page.locator('input[name="displayName"]').fill('Human Alice')
  await page.locator('input[name="password"]').fill('initial-passphrase-123')
  await page.locator('button[type="submit"]').click()

  // Lands on /recovery-codes/ with 8 real server-issued recovery codes
  await page.waitForFunction(() => location.pathname.startsWith('/recovery-codes'), null, { timeout: 30_000 })
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  const codeItems = page.locator('.code-grid li')
  await expect(codeItems).toHaveCount(8)
  const firstCode = (await codeItems.nth(0).textContent()).trim()
  const thirdCode = (await codeItems.nth(2).textContent()).trim()
  expect(thirdCode).not.toBe('A9WS-4DFG-7HJK-0PQR')

  const continueBtn = page.getByRole('button', { name: 'Continue to app' })
  await page.locator('#recovery-confirm').fill(thirdCode)
  await expect(continueBtn).toBeEnabled()
  await continueBtn.click()
  await page.waitForFunction(() => location.pathname.startsWith('/app'), null, { timeout: 30_000 })

  // Now test real account recovery using the human username + 1st recovery code
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await page.goto('/recover/')
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  await page.locator('input[name="username"]').fill(humanUser)
  await page.locator('input[name="code"]').fill(firstCode)
  await page.locator('input[name="newPassword"]').fill('recovered-passphrase-456')
  await page.locator('input[name="confirmPassword"]').fill('recovered-passphrase-456')
  await page.locator('button[type="submit"]').click()
  await page.waitForFunction(() => location.pathname.startsWith('/app'), null, { timeout: 30_000 })
})

test('message send, sync and read-state work end to end against SQLite', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  const room = await page.evaluate(async (headers) => {
    const response = await fetch('/api/v1/rooms', {
      method: 'POST', headers, body: '{}'
    })
    return response.json()
  }, await pageAuth(page, { 'content-type': 'application/json' }))
  expect(room.id).toBeTruthy()

  const epoch = await page.evaluate(async ({ roomId, headers }) => (
    await (await fetch(`/api/v1/rooms/${roomId}/epoch`, { headers })).json()
  ).epoch, { roomId: room.id, headers: await pageAuth(page) })

  const message = await page.evaluate(async ({ roomId, headers, epoch }) => {
    const devicesRes = await fetch('/api/v1/users/me/devices', {
      headers: { authorization: `Bearer ${localStorage.getItem('atoll_session_token')}` }
    })
    const devices = await devicesRes.json()
    const response = await fetch(`/api/v1/rooms/${roomId}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sender_client_id: devices.devices?.[0]?.client_id ?? 'client-1',
        epoch,
        content_type: 'application',
        ciphertext: 'aGVsbG8='
      })
    })
    return response.json()
  }, { roomId: room.id, headers: await pageAuth(page, { 'content-type': 'application/json' }), epoch })
  expect(message.message_id).toBeTruthy()

  const sync = await page.evaluate(async (headers) => (
    await fetch('/api/v1/users/me/sync?since_seq=0', { headers })
  ).json(), await pageAuth(page))
  expect(sync).toBeTruthy()

  const readState = await page.evaluate(async ({ roomId, messageId, headers }) => {
    const response = await fetch('/api/v1/users/me/read-state', {
      method: 'POST',
      headers,
      body: JSON.stringify({ room_id: roomId, last_read_message_id: messageId })
    })
    return response.status
  }, { roomId: room.id, messageId: message.message_id, headers: await pageAuth(page, { 'content-type': 'application/json' }) })
  expect(readState).toBe(200)

  guard.assertClean()
})

test('C2SP encrypted attachment upload and 206 ranged download work end to end', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  const room = await page.evaluate(async (headers) => {
    const response = await fetch('/api/v1/rooms', { method: 'POST', headers, body: '{}' })
    return response.json()
  }, await pageAuth(page, { 'content-type': 'application/json' }))

  const encrypted = await encryptAttachment(new Uint8Array([1, 2, 3, 4]))
  const upload = await page.evaluate(async ({ payload, roomId, headers }) => {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(payload.ciphertext)]), 'blob.bin')
    form.append('claimed_id', payload.fileId)
    form.append('plaintext_size', String(payload.paddedSize))
    form.append('encrypted_size', String(payload.encryptedSize))
    form.append('chunk_size', '16384')
    form.append('chunk_count', String(payload.chunkCount))
    form.append('nonce_prefix', payload.noncePrefix)
    form.append('base_counter', '0')
    form.append('content_type', 'application/octet-stream')
    const response = await fetch(`/api/v1/rooms/${roomId}/attachments`, { method: 'POST', headers, body: form })
    return { status: response.status, body: await response.json() }
  }, {
    roomId: room.id,
    headers: await pageAuth(page),
    payload: {
      ciphertext: [...encrypted.ciphertext],
      fileId: encrypted.fileId,
      paddedSize: encrypted.paddedSize,
      encryptedSize: encrypted.encryptedSize,
      chunkCount: encrypted.chunkCount,
      noncePrefix: Buffer.from(encrypted.noncePrefix).toString('base64url')
    }
  })
  expect(upload.status).toBe(201)
  expect(upload.body.plaintext_size).toBe(65536)

  const downloadStatus = await page.evaluate(async ({ id, headers }) => {
    const response = await fetch(`/api/v1/attachments/${id}`, { headers: { ...headers, Range: 'bytes=0-63' } })
    return response.status
  }, { id: upload.body.id, headers: await pageAuth(page) })
  expect(downloadStatus).toBe(206)

  guard.assertClean()
})

test('TURN credentials, call join, signal, and end work end to end', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  const turn = await page.evaluate(async (headers) => (
    await fetch('/api/v1/calls/turn-credentials', { method: 'POST', headers })
  ).json(), await pageAuth(page))
  expect(Array.isArray(turn.urls)).toBe(true)

  const room = await page.evaluate(async (headers) => (
    await fetch('/api/v1/rooms', { method: 'POST', headers, body: '{}' })
  ).json(), await pageAuth(page, { 'content-type': 'application/json' }))
  const userId = await page.evaluate(async (headers) => (
    await (await fetch('/api/v1/users/me', { headers })).json()
  ).id, await pageAuth(page))
  const clientId = await page.evaluate(async (headers) => (
    await (await fetch('/api/v1/users/me/devices', { headers })).json()
  ).devices?.[0]?.client_id, await pageAuth(page))

  const joined = await page.evaluate(async ({ headers, roomId, clientId }) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/calls/call-1/join`, {
      method: 'POST', headers, body: JSON.stringify({ client_id: clientId })
    })
    return response.status
  }, { headers: await pageAuth(page, { 'content-type': 'application/json' }), roomId: room.id, clientId })
  expect(joined).toBe(200)

  const signalled = await page.evaluate(async ({ headers, roomId, clientId, userId }) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/calls/call-1/signal`, {
      method: 'POST', headers,
      body: JSON.stringify({ sender_client_id: clientId, target_user_id: userId, target_client_id: clientId, envelope: 'AA' })
    })
    return response.status
  }, { headers: await pageAuth(page, { 'content-type': 'application/json' }), roomId: room.id, clientId, userId })
  expect(signalled).toBe(200)

  const ended = await page.evaluate(async ({ headers, roomId }) => (
    await fetch(`/api/v1/rooms/${roomId}/calls/call-1/end`, { method: 'POST', headers })
  ).status, { headers: await pageAuth(page), roomId: room.id })
  expect(ended).toBe(200)

  guard.assertClean()
})
