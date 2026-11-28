import { expect, test } from '@playwright/test'

import { encryptAttachment } from '../../src/lib/c2sp.js'
import { createFixtureState, installFixtures } from './fixtures/api.js'

const live = Boolean(process.env.ATOLL_E2E_BASE_URL)

async function setup(page) {
  const state = createFixtureState()
  if (!live) await installFixtures(page, state)
  return state
}

async function register(page, username, password) {
  await page.goto('/register/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.getByTestId('username').fill(username)
  await page.getByTestId('password').fill(password)
  await page.getByTestId('submit').click()
  await page.waitForURL('**/recovery-codes/')
}

async function login(page, username, password) {
  await page.goto('/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.getByTestId('username').fill(username)
  await page.getByTestId('password').fill(password)
  await page.getByTestId('submit').click()
  await page.waitForURL('**/app/')
}

test('registration completes real OPAQUE and shows recovery codes', async ({ page }) => {
  test.skip(live, 'live registration needs a disposable invite code')
  await setup(page)
  await register(page, 'alice', 'correct horse battery staple')
  await expect(page.locator('app-auth')).toHaveCount(0)
})

test('login completes real OPAQUE and enters the app', async ({ page }) => {
  await setup(page)
  if (!live) await register(page, 'alice', 'correct horse battery staple')
  await login(page, process.env.ATOLL_E2E_USERNAME ?? 'alice', process.env.ATOLL_E2E_PASSWORD ?? 'correct horse battery staple')
  await expect(page.locator('app-auth')).toHaveCount(0)
})

test('message send, sync and read-state work end to end', async ({ page }) => {
  await setup(page)
  if (!live) {
    await register(page, 'alice', 'correct horse battery staple')
    await login(page, 'alice', 'correct horse battery staple')
  }

  const room = await page.evaluate(async () => {
    const response = await fetch('/api/v1/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    return response.json()
  })
  const message = await page.evaluate(async (roomId) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sender_client_id: 'client-1', epoch: 1, content_type: 'text', ciphertext: 'aGVsbG8' })
    })
    return response.json()
  }, room.id)
  expect(message.content_type).toBe('text')

  const sync = await page.evaluate(async () => (await fetch('/api/v1/users/me/sync')).json())
  expect(sync.full_resync_required).toBe(false)

  const readState = await page.evaluate(async (payload) => {
    const response = await fetch('/api/v1/users/me/read-state', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    })
    return response.status
  }, { room_id: room.id, last_read_message_id: message.id })
  expect(readState).toBe(200)
})

test('attachment upload and ranged download work end to end', async ({ page }) => {
  test.skip(live, 'live upload requires a room membership and bearer token through the UI')
  await setup(page)
  await register(page, 'alice', 'correct horse battery staple')
  await login(page, 'alice', 'correct horse battery staple')

  const encrypted = await encryptAttachment(new Uint8Array([1, 2, 3, 4]))
  const upload = await page.evaluate(async (payload) => {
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
    const response = await fetch('/api/v1/rooms/room-1/attachments', { method: 'POST', body: form })
    return { status: response.status, body: await response.json() }
  }, {
    ciphertext: [...encrypted.ciphertext],
    fileId: encrypted.fileId,
    paddedSize: encrypted.paddedSize,
    encryptedSize: encrypted.encryptedSize,
    chunkCount: encrypted.chunkCount,
    noncePrefix: Buffer.from(encrypted.noncePrefix).toString('base64url')
  })
  expect(upload.status).toBe(201)
  expect(upload.body.plaintext_size).toBe(65536)

  const downloadStatus = await page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/attachments/${id}`, { headers: { Range: 'bytes=0-63' } })
    return response.status
  }, upload.body.id)
  expect(downloadStatus).toBe(206)
})

test('TURN, call join, signal, leave and end work end to end', async ({ page }) => {
  await setup(page)
  if (!live) {
    await register(page, 'alice', 'correct horse battery staple')
    await login(page, 'alice', 'correct horse battery staple')
  }

  const turn = await page.evaluate(async () => (await fetch('/api/v1/calls/turn-credentials')).json())
  expect(Array.isArray(turn.urls)).toBe(true)

  const joined = await page.evaluate(async () => {
    const response = await fetch('/api/v1/rooms/room-1/calls/call-1/join', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'client-1' })
    })
    return response.status
  })
  expect(joined).toBe(200)

  const signalled = await page.evaluate(async () => {
    const response = await fetch('/api/v1/rooms/room-1/calls/call-1/signal', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sender_client_id: 'client-1', target_user_id: 'user-1', target_client_id: 'client-2', envelope: 'AA' })
    })
    return response.status
  })
  expect(signalled).toBe(200)

  const ended = await page.evaluate(async () => (await fetch('/api/v1/rooms/room-1/calls/call-1/end', { method: 'POST' })).status)
  expect(ended).toBe(200)
})
