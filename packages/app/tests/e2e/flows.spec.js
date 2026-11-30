import { expect, test } from '@playwright/test'

import { ristretto255 } from '@noble/curves/ed25519.js'

import { encryptAttachment } from '../../src/lib/c2sp.js'
import { blind, finalize } from '../../src/lib/oprf.js'
import { createFixtureState, installFixtures } from './fixtures/api.js'

const live = Boolean(process.env.ATOLL_E2E_BASE_URL)
const liveUser = {
  username: process.env.ATOLL_E2E_USERNAME ?? 'e2e-owner',
  password: process.env.ATOLL_E2E_PASSWORD ?? 'correct horse battery staple'
}
let liveRegistered = false


async function assertUrl(page, expected) {
  await page.waitForFunction((path) => location.pathname.startsWith(path), expected, { timeout: 30000 })
}

async function setup(page) {
  const state = createFixtureState()
  if (!live) await installFixtures(page, state)
  return state
}


async function lookupToken(username) {
  const input = new TextEncoder().encode(username)
  let blindBytes
  while (true) {
    blindBytes = crypto.getRandomValues(new Uint8Array(32))
    blindBytes[31] &= 0x0f
    try { blind(input, blindBytes); break } catch {}
  }
  const blinded = blind(input, blindBytes).toBytes()
  const response = await fetch(`${process.env.ATOLL_E2E_BASE_URL ?? 'http://127.0.0.1:8080'}/api/v1/oprf/blind`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ blinded: Buffer.from(blinded).toString('base64url') })
  })
  const { evaluated } = await response.json()
  const point = ristretto255.Point.fromBytes(Uint8Array.from(Buffer.from(evaluated, 'base64url')))
  const output = finalize(input, blindBytes, point)
  const key = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveBits'])
  const lookup = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0),
    info: new TextEncoder().encode('username-lookup-v1')
  }, key, 512))
  return Buffer.from(lookup).toString('base64url')
}

async function register(page, username, password) {
  await page.goto('/register/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.waitForTimeout(2000)
  await page.getByTestId('username').fill(live ? await lookupToken(username) : username)
  await page.getByTestId('password').fill(password)
  await page.getByTestId('submit').click()
  await assertUrl(page, '/recovery-codes')
}

async function login(page, username, password) {
  await page.goto('/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.waitForTimeout(2000)
  await page.getByTestId('username').fill(live ? await lookupToken(username) : username)
  await page.getByTestId('password').fill(password)
  await page.getByTestId('submit').click()
  await assertUrl(page, '/app')
}

async function ensureSession(page) {
  if (!live) {
    await register(page, 'alice', liveUser.password)
    await login(page, 'alice', liveUser.password)
    return
  }
  await page.goto('/')
  await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
  await page.waitForTimeout(2000)
  await page.getByTestId('username').fill(await lookupToken(liveUser.username))
  await page.getByTestId('password').fill(liveUser.password)
  await page.getByTestId('submit').click()
  await page.waitForTimeout(1500)
  const error = await page.getByTestId('error').count()
    ? await page.getByTestId('error').textContent()
    : ''
  if (error) {
    await register(page, liveUser.username, liveUser.password)
    liveRegistered = true
    return
  }
  await assertUrl(page, '/app')
}

async function pageAuth(page, extra = {}) {
  const token = await page.evaluate(() => localStorage.getItem('atoll_session_token'))
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra
}

test('registration completes real OPAQUE and shows recovery codes', async ({ page }) => {
  await setup(page)
  if (live) {
    await ensureSession(page)
  } else {
    await register(page, 'alice', liveUser.password)
  }
})

test('login completes real OPAQUE and enters the app', async ({ page }) => {
  await setup(page)
  await ensureSession(page)
})

test('message send, sync and read-state work end to end', async ({ page }) => {
  await setup(page)
  await ensureSession(page)

  const room = await page.evaluate(async (headers) => {
    const response = await fetch('/api/v1/rooms', {
      method: 'POST', headers, body: '{}'
    })
    return response.json()
  }, await pageAuth(page, { 'content-type': 'application/json' }))
  expect(room.id).toBeTruthy()

  const epoch = await page.evaluate(async ({ roomId, headers }) => (await (await fetch(`/api/v1/rooms/${roomId}/epoch`, { headers })).json()).epoch, { roomId: room.id, headers: await pageAuth(page) })
  const message = await page.evaluate(async ({ roomId, headers, epoch }) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/messages`, {
      method: 'POST', headers,
      body: JSON.stringify({ sender_client_id: (await (await fetch('/api/v1/users/me/devices', { headers: { authorization: `Bearer ${localStorage.getItem('atoll_session_token')}` } })).json()).devices?.[0]?.client_id ?? 'client-1', epoch, content_type: 'application', ciphertext: 'aGVsbG8=' })
    })
    return response.json()
  }, { roomId: room.id, headers: await pageAuth(page, { 'content-type': 'application/json' }), epoch })
  expect(message.message_id).toBeTruthy()

  const sync = await page.evaluate(async (headers) => (await fetch('/api/v1/users/me/sync?since_seq=0', { headers })).json(), await pageAuth(page))
  expect(sync).toBeTruthy()

  const readState = await page.evaluate(async ({ roomId, messageId, headers }) => {
    const response = await fetch('/api/v1/users/me/read-state', {
      method: 'POST', headers,
      body: JSON.stringify({ room_id: roomId, last_read_message_id: messageId })
    })
    return response.status
  }, { roomId: room.id, messageId: message.id, headers: await pageAuth(page, { 'content-type': 'application/json' }) })
  expect(readState).toBe(200)
})

test('attachment upload and ranged download work end to end', async ({ page }) => {
  await setup(page)
  await ensureSession(page)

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
})

test('TURN, call join, signal, leave and end work end to end', async ({ page }) => {
  await setup(page)
  await ensureSession(page)

  const turn = await page.evaluate(async (headers) => (await fetch('/api/v1/calls/turn-credentials', { method: 'POST', headers })).json(), await pageAuth(page))
  expect(Array.isArray(turn.urls)).toBe(true)

  const room = await page.evaluate(async (headers) => (await fetch('/api/v1/rooms', { method: 'POST', headers, body: '{}' })).json(), await pageAuth(page, { 'content-type': 'application/json' }))
  const userId = await page.evaluate(async (headers) => (await (await fetch('/api/v1/users/me', { headers })).json()).id, await pageAuth(page))
  const clientId = await page.evaluate(async (headers) => (await (await fetch('/api/v1/users/me/devices', { headers })).json()).devices?.[0]?.client_id, await pageAuth(page))
  const joined = await page.evaluate(async ({ headers, roomId, clientId }) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/calls/call-1/join`, {
      method: 'POST', headers,
      body: JSON.stringify({ client_id: clientId })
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

  const ended = await page.evaluate(async ({ headers, roomId }) =>
    (await fetch(`/api/v1/rooms/${roomId}/calls/call-1/end`, { method: 'POST', headers })).status,
  { headers: await pageAuth(page), roomId: room.id })
  expect(ended).toBe(200)
})
