import { expect } from '@playwright/test'
import { ristretto255 } from '@noble/curves/ed25519.js'
import { blind, finalize } from '../../src/lib/oprf.js'

export const BASE_URL = process.env.ATOLL_E2E_BASE_URL ?? 'http://127.0.0.1:8080'

export const OWNER_USER = {
  username: process.env.ATOLL_E2E_USERNAME ?? 'e2e-owner',
  password: process.env.ATOLL_E2E_PASSWORD ?? 'correct horse battery staple'
}

export async function assertUrl(page, expected) {
  await page.waitForFunction((path) => location.pathname.startsWith(path), expected, { timeout: 30_000 })
}

export async function lookupToken(username) {
  const input = new TextEncoder().encode(username)
  let blindBytes
  while (true) {
    blindBytes = crypto.getRandomValues(new Uint8Array(32))
    blindBytes[31] &= 0x0f
    try { blind(input, blindBytes); break } catch {}
  }
  const blinded = blind(input, blindBytes).toBytes()
  const response = await fetch(`${BASE_URL}/api/v1/oprf/blind`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ blinded: Buffer.from(blinded).toString('base64url') })
  })
  expect(response.ok).toBe(true)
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

export async function waitForHydrated(page) {
  await page.locator('[data-auth-ready="true"]').waitFor({ timeout: 15_000 })
}

export async function registerUser(page, username, password, inviteCode = null) {
  const url = inviteCode ? `/register/?invite=${encodeURIComponent(inviteCode)}` : '/register/'
  await page.goto(url)
  await waitForHydrated(page)
  const inviteInput = page.locator('input[name="invite"]')
  if (await inviteInput.count() && await inviteInput.first().isVisible()) {
    if (inviteCode) await inviteInput.first().fill(inviteCode)
    await page.locator('button[type="submit"]').click()
  }
  await page.locator('input[name="username"]').waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[name="password"]').fill(password)
  await page.locator('button[type="submit"]').click()
  await assertUrl(page, '/recovery-codes')
}

const MORE_RAIL_IDS = new Set(['core.links', 'core.documents', 'core.settings', 'core.admin'])

/**
 * Clicks a rail destination on any viewport: the mobile bottom bar (with the
 * More sheet) drills in, the desktop rail is always visible.
 */
export async function clickRail(page, extId) {
  const isMobile = (page.viewportSize()?.width ?? 1280) < 768
  if (isMobile) {
    const backBtn = page.locator('[data-action="mobile-back"]')
    if (await backBtn.isVisible()) await backBtn.click()
    if (MORE_RAIL_IDS.has(extId)) await page.locator('[data-action="rail-more"]').click()
  }
  await page.locator(`[data-rail-id="${extId}"]`).click()
}

/**
 * Leaves the mobile detail view (no-op on wider viewports).
 */
export async function backIfVisible(page) {
  const backBtn = page.locator('[data-action="mobile-back"]')
  if (await backBtn.isVisible().catch(() => false)) await backBtn.click()
}

export async function waitForAppShell(page) {
  await assertUrl(page, '/app')
  await page.locator('rail-host .rail-host').waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('surface-host .surface-host').waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('chat-room-list .chat-rooms').waitFor({ state: 'visible', timeout: 15_000 })
}

export async function loginUser(page, username, password) {
  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.removeItem('atoll_session_token')
    localStorage.removeItem('atoll_device_id')
    sessionStorage.clear()
    // The session now lives in encrypted IndexedDB, so a real logout has to
    // remove that store as well.
    await new Promise((resolve) => {
      const request = indexedDB.deleteDatabase('atoll-secure')
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    })
  })
  await page.goto('/')
  await waitForHydrated(page)
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[name="password"]').fill(password)
  await page.locator('button[type="submit"]').click()
  await waitForAppShell(page)
}

export async function ensureOwnerSession(page) {
  await page.goto('/')
  // If already signed in, app-auth-login redirects to /app/ automatically
  await Promise.race([
    page.locator('[data-auth-ready="true"]').waitFor({ timeout: 15_000 }),
    page.waitForFunction(() => location.pathname.startsWith('/app'), null, { timeout: 15_000 })
  ])
  if (await page.evaluate(() => location.pathname.startsWith('/app'))) {
    await waitForAppShell(page)
    return
  }

  await page.locator('input[name="username"]').fill(OWNER_USER.username)
  await page.locator('input[name="password"]').fill(OWNER_USER.password)
  await page.locator('button[type="submit"]').click()

  await Promise.race([
    page.waitForFunction(() => location.pathname.startsWith('/app'), null, { timeout: 15_000 }),
    page.locator('.auth-form__message--error:not([hidden])').waitFor({ timeout: 15_000 })
  ])

  if (!(await page.evaluate(() => location.pathname.startsWith('/app')))) {
    await registerUser(page, OWNER_USER.username, OWNER_USER.password)
    await page.goto('/app/')
  }
  await waitForAppShell(page)
}

/**
 * Reads the session token from secure storage (encrypted IndexedDB).
 * The token is intentionally never written to Web Storage.
 */
export async function readSessionToken(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('atoll-secure')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = (store, key) => new Promise((resolve, reject) => {
      const transaction = db.transaction(store, 'readonly')
      const request = transaction.objectStore(store).get(key)
      request.onsuccess = () => resolve(request.result ?? null)
      request.onerror = () => reject(request.error)
    })
    const [record, deviceKey] = await Promise.all([
      read('secrets', 'session_token'),
      read('keys', 'device-key')
    ])
    if (!record || !deviceKey) return null
    const fromBase64 = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0))
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(record.iv) },
      deviceKey,
      fromBase64(record.ct)
    )
    return new TextDecoder().decode(plaintext)
  })
}

export async function pageAuth(page, extra = {}) {
  const token = await readSessionToken(page)
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra
}

/**
 * Attach a strict response guard that fails if any /api/v1/* call returns >= 400
 * unless explicitly allow-listed.
 */
export function attachStrictApiGuard(page, { allow = [] } = {}) {
  const failures = []
  page.on('response', (response) => {
    const url = response.url()
    if (!url.includes('/api/v1/')) return
    const status = response.status()
    if (status < 400) return
    const allowed = allow.some((rule) =>
      typeof rule === 'function' ? rule(response) : url.includes(rule)
    )
    if (!allowed) {
      failures.push(`${response.request().method()} ${url} -> ${status}`)
    }
  })
  return {
    assertClean() {
      expect(failures, `Unexpected /api/v1/* errors:\n${failures.join('\n')}`).toEqual([])
    }
  }
}
