import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { createLinkKeys, fromBase64Url, linkCode, openBundle, toBase64Url } from '../src/lib/device-link/crypto.js'
import { openApp } from './helpers/open-app.js'
import { seedMessageAttachments } from './helpers/seed-media.js'


const crc32 = (bytes) => {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

const pngChunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const name = Buffer.from(type)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0)
  return Buffer.concat([length, name, data, crc])
}

const solidPng = (width, height) => {
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = 196
    row[2 + x * 3] = 108
    row[3 + x * 3] = 64
  }
  const raw = Buffer.alloc(row.length * height)
  for (let y = 0; y < height; y += 1) row.copy(raw, y * row.length)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')
const fromBase64 = (value) => Uint8Array.from(Buffer.from(value, 'base64'))

const MORE_RAIL_IDS = new Set(['core.links', 'core.settings', 'core.admin'])

async function clickRail(page, extId, isMobile) {
  if (isMobile) {
    const backBtn = page.locator('[data-action="mobile-back"]')
    if (await backBtn.isVisible()) {
      await backBtn.click()
    }
    if (MORE_RAIL_IDS.has(extId)) {
      await page.locator('[data-action="rail-more"]').click()
    }
  }
  await page.locator(`[data-rail-id="${extId}"]`).click()
}

const chooseMessageAction = async (page, bubble, name) => {
  await bubble.locator('[data-action="message-menu"]').click()
  const menu = page.locator('ui-menu[role="menu"]').last()
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name }).click()
}

const reactFromQuickMenu = async (page, message, emoji = '👍') => {
  await message.locator('[data-action="react-msg"]').click()
  const menu = page.locator('chat-quick-reactions')
  await expect(menu).toBeVisible()
  await menu.locator('[data-action="quick-reaction"]', { hasText: emoji }).click()
  await expect(menu).toHaveCount(0)
}

const createRoom = async (page, name) => {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
}

const waitForHydrated = async (page) => {
  await page.locator('[data-auth-ready="true"]').waitFor({ timeout: 15_000 })
}

const openRoomPage = async (page, pageId) => {
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  if (!(await dialog.isVisible().catch(() => false))) {
    await page.locator('[data-action="room-settings"]').click()
    await expect(dialog).toBeVisible()
  }
  await dialog.locator(`[data-room-page="${pageId}"]`).click()
  const pageModal = page.locator('chat-room-settings-modal .room-subpage-layer ui-modal[presentation="subpage"]').last()
  await expect(pageModal).toBeVisible()
  return pageModal
}
const backRoomPage = async (page) => {
  const pageModal = page.locator('chat-room-settings-modal .room-subpage-layer ui-modal[presentation="subpage"]').last()
  await pageModal.getByRole('button', { name: 'Back' }).click()
  await expect(pageModal).toHaveCount(0)
}

const swipeBackOn = async (locator) => {
  await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const startX = rect.left + Math.min(60, rect.width / 5)
    const y = rect.top + Math.min(160, rect.height / 3)
    const endX = startX + Math.max(120, rect.width * 0.4)
    const fire = (type, x) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true,
      composed: true,
      pointerId: 42,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      clientX: x,
      clientY: y
    }))
    fire('pointerdown', startX)
    fire('pointermove', (startX + endX) / 2)
    fire('pointermove', endX)
    fire('pointerup', endX)
  })
}

// Seeds the legacy token once so navigations after the auth plugin migrates
// and clears it do not re-inject a rejected session.
const seedSessionTokenOnce = (page, token) => page.addInitScript((value) => {
  if (sessionStorage.getItem('atoll_test_token_seeded')) return
  sessionStorage.setItem('atoll_test_token_seeded', '1')
  localStorage.setItem('atoll_session_token', value)
}, token)

test('app redirects to the login page without a session token @auth @critical', async ({ page }) => {
  await page.goto('/app/')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('app-auth-login')).toBeVisible()
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
})

test('boot screen is in the initial HTML before app scripts run @auth', async ({ page }) => {
  await page.route('**/assets/js/**', (route) => route.abort())
  await page.goto('/')
  const boot = page.locator('[data-testid="app-boot-screen"]')
  await expect(boot).toBeVisible()
  await expect(boot.locator('.app-boot__logo')).toBeVisible()
  await expect(boot.locator('.app-boot__progress')).toBeVisible()
  await expect(boot.locator('.app-boot__status')).toContainText('…')
})

test('app shows the auth gate when the session is rejected @auth @critical', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'unauthorized' })
  }))
  await page.goto('/app/')
  const gate = page.locator('surface-host .surface-host__gate')
  await expect(gate).toBeVisible()
  await expect(gate.getByRole('link', { name: 'Sign in' })).toBeVisible()
})

test('boot screen respects reduced motion @auth', async ({ page }) => {
  await page.route('**/assets/js/**', (route) => route.abort())
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const bar = page.locator('.app-boot__bar')
  await expect(bar).toBeVisible()
  await expect(bar).toHaveCSS('animation-name', 'none')
  await expect(bar).toHaveCSS('transform', /matrix/)
})

test('a stored token enters the shell behind the boot screen without showing login @auth', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await seedSessionTokenOnce(page, 'test-session-token')
  let releaseInstance
  const instanceGate = new Promise((resolve) => { releaseInstance = resolve })
  let instanceRequested
  const instanceRequestedPromise = new Promise((resolve) => { instanceRequested = resolve })
  await page.route(/\/assets\/js\/instance-[A-Z0-9]+\.js$/, async (route) => {
    instanceRequested()
    await instanceGate
    await route.continue()
  })
  let userRequests = 0
  let releaseUser
  const userGate = new Promise((resolve) => { releaseUser = resolve })
  await page.route(/\/api\/v1\/users\/me$/, async (route) => {
    userRequests += 1
    await userGate
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'user-test' })
    })
  })

  await page.goto('/')
  await instanceRequestedPromise
  const boot = page.locator('[data-testid="app-boot-screen"]')
  const bar = boot.locator('.app-boot__bar')
  const status = boot.locator('[data-app-boot-status]')
  await expect(boot).toBeVisible()
  await expect(boot).toHaveAttribute('role', 'status')
  await expect(boot).toHaveAttribute('aria-label', 'Loading…')
  await expect(boot.locator('.app-boot__logo')).toBeVisible()
  await expect(status).toHaveText(/Charting the atoll…|Warming up the lagoon…|Raking the sand…|Counting the coconuts…|Polishing the coral…|Tuning the trade winds…/)
  await expect(page.locator('app-auth-login .auth-login-view')).toBeHidden()
  expect(userRequests).toBe(0)
  await expect.poll(() => bar.evaluate((el) => el.getAnimations().length)).toBeGreaterThan(0)
  const rootAnimationName = await bar.evaluate((el) => getComputedStyle(el).animationName)
  expect(rootAnimationName).toBe('app-boot-slide')
  expect(await bar.evaluate((el) => getComputedStyle(el).animationDelay)).toMatch(/^-\d/)
  const rootTransform = await bar.evaluate((el) => getComputedStyle(el).transform)
  await expect.poll(async () => (await bar.evaluate((el) => getComputedStyle(el).transform)) !== rootTransform, { timeout: 2000 }).toBe(true)

  releaseInstance()
  await page.waitForURL(/\/app\/(?:index\.html)?$/)
  await expect(boot).toBeVisible()
  await expect.poll(() => userRequests).toBe(1)
  await expect.poll(() => bar.evaluate((el) => el.getAnimations().length)).toBeGreaterThan(0)
  expect(await bar.evaluate((el) => getComputedStyle(el).animationDelay)).toMatch(/^-\d/)
  const phraseBefore = await status.textContent()
  await expect.poll(() => status.textContent(), { timeout: 3500 }).not.toBe(phraseBefore)

  releaseUser()
  await expect(boot).toBeHidden()
  await expect(page.locator('rail-host .rail-host')).toBeVisible()
  expect(userRequests).toBe(1)
})

test('a rejected stored token clears the session and returns cleanly to login @auth @critical', async ({ page }) => {
  await seedSessionTokenOnce(page, 'rejected-token')
  let userRequests = 0
  await page.route(/\/api\/v1\/users\/me$/, (route) => {
    userRequests += 1
    return route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'unauthorized' })
    })
  })

  await page.goto('/')
  await page.waitForURL(/\/app\/(?:index\.html)?$/)
  const gate = page.locator('surface-host .surface-host__gate')
  await expect(gate).toBeVisible()
  await expect(gate).toContainText('session has expired')
  await gate.locator('[data-action="gate-sign-in"]').click()
  await page.waitForFunction(() => location.pathname === '/')
  await waitForHydrated(page)
  await expect(page.locator('app-auth-login .auth-login-view')).toBeVisible()
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden()
  await page.waitForTimeout(250)
  await page.waitForFunction(() => location.pathname === '/')
  expect(userRequests).toBe(1)
})

test('a stalled session check times out into the offline-capable shell @auth', async ({ page }) => {
  await seedSessionTokenOnce(page, 'offline-token')
  let userRequests = 0
  await page.route(/\/api\/v1\/users\/me$/, async (route) => {
    userRequests += 1
    await new Promise((resolve) => setTimeout(resolve, 5600))
    await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }).catch(() => {})
  })

  await page.goto('/app/')
  const boot = page.locator('[data-testid="app-boot-screen"]')
  await expect(boot).toBeVisible()
  await expect(boot).toBeHidden({ timeout: 8000 })
  await expect(page.locator('rail-host .rail-host')).toBeVisible()
  await expect(page).toHaveURL(/\/app\//)
  expect(userRequests).toBe(1)
})

test('offline boot retries session on online and starts the outbound queue once authenticated @auth @chat @critical', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'offline-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  let online = false
  let userRequests = 0
  await page.route(/\/api\/v1\/users\/me$/, (route) => {
    userRequests += 1
    if (!online) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'user-test' })
    })
  })
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'room-offline-retry' })
    })
  })
  let messagePosts = 0
  await page.route(/\/api\/v1\/rooms\/room-offline-retry\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (route.request().postDataJSON()?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    messagePosts += 1
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: `srv-offline-${messagePosts}`, epoch: 1, seq: messagePosts })
    })
  })

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden({ timeout: 15_000 })
  await expect(page.locator('rail-host .rail-host')).toBeVisible()
  await expect.poll(() => userRequests).toBeGreaterThan(0)
  const bootAttempts = userRequests

  online = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => userRequests).toBeGreaterThan(bootAttempts)
  await expect.poll(() => page.evaluate(() =>
    document.querySelector('surface-host')?._resolvedClientContext?.auth?.session?.()?.user_id ?? null
  )).toBe('user-test')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden({ timeout: 15_000 })
  await page.waitForTimeout(150)

  await createRoom(page, 'Recovered Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Recovered Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('sent after reconnect')
  await composer.press('Enter')
  await expect(page.locator('[data-send-state="sent"]').last()).toBeVisible({ timeout: 15_000 })
  expect(messagePosts).toBe(1)
})

test('cached offline session identity boots the user session offline and revalidates on reconnect @auth @chat @critical', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'cached-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  let online = true
  let userRequests = 0
  await page.route(/\/api\/v1\/users\/me$/, (route) => {
    userRequests += 1
    if (!online) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'user-cached' })
    })
  })
  const sessionState = () => page.evaluate(() => {
    const ctx = document.querySelector('surface-host')?._resolvedClientContext
    return {
      userId: ctx?.auth?.session?.()?.user_id ?? null,
      offline: ctx?.auth?.isOfflineSession?.() ?? null
    }
  })

  await page.goto('/app/')
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden({ timeout: 15_000 })
  await expect.poll(sessionState).toEqual({ userId: 'user-cached', offline: false })
  const onlineRequests = userRequests

  online = false
  await page.reload()
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden({ timeout: 15_000 })
  await expect.poll(() => userRequests).toBeGreaterThan(onlineRequests)
  await expect.poll(sessionState).toEqual({ userId: 'user-cached', offline: true })
  const offlineRequests = userRequests

  online = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => userRequests).toBeGreaterThan(offlineRequests)
  await expect.poll(sessionState).toEqual({ userId: 'user-cached', offline: false })
  await expect(page.locator('[data-testid="app-boot-screen"]')).toBeHidden({ timeout: 15_000 })
})

test('auth gate renders the full login view with navigation links and instance modal @auth', async ({ page }) => {
  await page.goto('/')
  await waitForHydrated(page)
  await expect(page.locator('app-auth-login')).toBeVisible()
  await expect(page.locator('app-auth-login')).not.toContainText('Self-hosted')
  await expect(page.locator('app-auth-login .auth-footer')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Licenses & credits' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/register/')
  await expect(page.getByRole('link', { name: 'Lost access? Use a recovery code' })).toHaveAttribute('href', '/recover/')

  // Open V2-209 server/instance modal from auth gate
  await page.locator('.auth-instance-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'Change chat location' })
  await expect(dialog).toBeVisible()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})

test('instance picker validates island and custom server inputs and manages saved servers @auth', async ({ page }) => {
  await page.goto('/')
  await waitForHydrated(page)
  await page.locator('.auth-instance-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'Change chat location' })
  await expect(dialog).toBeVisible()

  const islandInput = page.locator('[data-instance-input="island"]')
  const customInput = page.locator('[data-instance-input="custom"]')
  const error = page.locator('[data-instance-error]')
  const confirm = page.locator('[data-modal-confirm]')

  await islandInput.fill('api')
  await confirm.click()
  await expect(error).toContainText("The Atoll Chat island name 'api' is reserved")

  await islandInput.fill('wake')
  await page.locator('button[data-instance-mode="custom"]').click()
  await customInput.fill('wake.atoll.chat')
  await expect(page.locator('[data-instance-panel="custom"]')).toBeHidden()
  await expect(islandInput).toHaveValue('wake')

  await page.getByRole('button', { name: 'Close' }).click()
  await page.evaluate(() => localStorage.setItem('atoll_saved_instances', JSON.stringify([
    'https://chat.example.com',
    'https://other.example.com'
  ])))
  await page.locator('.auth-instance-trigger').click()
  await expect(page.locator('[data-testid="saved-instance"]')).toHaveCount(2)
  await page.locator('[data-testid="remove-instance"]').first().click()
  await expect(page.locator('[data-testid="saved-instance"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="saved-instance"]').first()).toContainText('other.example.com')

  await page.goto('/?instance=http://localhost:8080')
  await waitForHydrated(page)
  await page.locator('.auth-instance-trigger').click()
  await expect(page.locator('[data-instance-current-host]')).toHaveText('localhost:8080')
  await expect(page.locator('[data-instance-current-type]')).toHaveText('Development')
})

test('native onboarding connects to an Atoll Chat island and remembers it for login @auth', async ({ page }) => {
  await page.addInitScript(() => {
    // Initialize the minimal mock before @capacitor/core loads; once it loads
    // it preserves Plugins and derives native status from the custom platform.
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          get: async () => ({ value: null }),
          set: async ({ value } = {}) => value ?? null,
          delete: async () => true,
          clear: async () => true
        }
      }
    }
  })
  const capabilitiesRequests = []
  let releaseCapabilities = null
  const capabilitiesGate = new Promise((resolve) => { releaseCapabilities = resolve })
  await page.route('https://wake.atoll.chat/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/capabilities') {
      capabilitiesRequests.push(route.request().url())
      await capabilitiesGate
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: '3.0.6',
          websocket: {
            protocol: 'pusher-v7',
            url: 'wss://wake.atoll.chat/realtime',
            app_key: 'wake-key',
            auth_endpoint: '/ws/auth'
          }
        })
      })
    }
    if (url.pathname === '/api/v1/users/me') {
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) })
    }
    return route.fulfill({ status: 404, body: '' })
  })

  await page.goto('/')
  await waitForHydrated(page)
  await expect(page.locator('[data-testid="server-onboarding"]')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Find your Atoll Chat island' })).toBeVisible()
  const illustration = page.locator('[data-testid="onboarding-illustration"]')
  await expect(illustration).toHaveAttribute('data-phase', 'idle')
  await expect(illustration.locator('source')).toHaveAttribute('srcset', '/assets/onboarding/choose-your-island.avif')
  await expect(illustration.locator('img')).toHaveAttribute('src', '/assets/onboarding/choose-your-island.png')
  await expect(page.locator('[data-testid="server-onboarding"] [data-instance-input="island"]')).toBeVisible()

  await page.locator('[data-testid="server-onboarding"] [data-instance-input="island"]').fill('wake')
  await page.locator('[data-testid="onboarding-connect"]').click()
  await expect(illustration).toHaveAttribute('data-phase', 'connecting')
  await expect(illustration.locator('source')).toHaveAttribute('srcset', '/assets/onboarding/connecting.avif')
  releaseCapabilities()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('atoll_instance_origin'))).toBe('https://wake.atoll.chat')
  expect(capabilitiesRequests.length).toBeGreaterThan(0)
  await expect.poll(() => page.evaluate(
    () => localStorage.getItem('atoll_saved_instances') ?? ''
  ).catch(() => '')).toContain('https://wake.atoll.chat')

  await expect(page.locator('[data-testid="server-onboarding"]')).toBeHidden({ timeout: 15_000 })
  await expect(page.locator('.auth-instance-trigger')).toContainText('wake.atoll.chat')
  const mascot = page.locator('app-auth-login .auth-mascot')
  await expect(mascot).toBeVisible()
  await expect(mascot.locator('source')).toHaveAttribute('srcset', '/assets/onboarding/remembered-server.avif')
})

test('native onboarding shows saved islands, switches to custom domains, and illustrates errors @auth', async ({ page }) => {
  await page.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          get: async () => ({ value: null }),
          set: async ({ value } = {}) => value ?? null,
          delete: async () => true,
          clear: async () => true
        }
      }
    }
    localStorage.setItem('atoll_saved_instances', JSON.stringify([
      'https://wake.atoll.chat',
      'https://chat.example.com'
    ]))
  })
  await page.goto('/')
  await waitForHydrated(page)
  await expect(page.locator('[data-testid="server-onboarding"]')).toBeVisible()
  const illustration = page.locator('[data-testid="onboarding-illustration"]')
  await expect(illustration.locator('source')).toHaveAttribute('srcset', '/assets/onboarding/remembered-server.avif')
  await expect(page.locator('[data-testid="server-onboarding"] [data-testid="saved-instance"]')).toHaveCount(2)
  await page.locator('[data-testid="server-onboarding"] [data-testid="saved-instance"]').first().click()
  await expect(page.locator('[data-testid="server-onboarding"] [data-instance-input="island"]')).toHaveValue('wake')

  await page.locator('[data-testid="server-onboarding"] [data-instance-input="island"]').fill('api')
  await page.locator('[data-testid="onboarding-connect"]').click()
  await expect(page.locator('[data-testid="server-onboarding"] [data-instance-error]')).toContainText("The Atoll Chat island name 'api' is reserved")
  await expect(illustration).toHaveAttribute('data-phase', 'error')
  await expect(illustration.locator('source')).toHaveAttribute('srcset', '/assets/onboarding/cannot-connect.avif')

  await page.locator('[data-testid="server-onboarding"] button[data-instance-mode="custom"]').click()
  await expect(page.locator('[data-testid="server-onboarding"] [data-instance-panel="custom"]')).toBeVisible()
  await expect(illustration).toHaveAttribute('data-phase', 'idle')
  await page.locator('[data-testid="server-onboarding"] [data-instance-input="custom"]').fill('wake.atoll.chat')
  await expect(page.locator('[data-testid="server-onboarding"] [data-instance-panel="custom"]')).toBeHidden()
  await expect(page.locator('[data-testid="server-onboarding"] [data-instance-input="island"]')).toHaveValue('wake')
})

test('native launch with a remembered server goes straight to login @auth', async ({ page }) => {
  await page.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          get: async () => ({ value: null }),
          set: async ({ value } = {}) => value ?? null,
          delete: async () => true,
          clear: async () => true
        }
      }
    }
    localStorage.setItem('atoll_instance_origin', 'https://wake.atoll.chat')
  })
  await page.route('https://wake.atoll.chat/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/capabilities') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: '3.0.6' }) })
    }
    if (url.pathname === '/api/v1/users/me') {
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) })
    }
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('/')
  await waitForHydrated(page)
  await expect(page.locator('[data-testid="server-onboarding"]')).toBeHidden()
  await expect(page.locator('app-auth-login .auth-card')).toBeVisible()
  await expect(page.locator('.auth-instance-trigger')).toContainText('wake.atoll.chat')
  await expect(page.locator('app-auth-login .auth-mascot')).toBeVisible()
})

test('native direct auth routes return to the requested page after server onboarding @auth', async ({ page }) => {
  await page.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          get: async () => ({ value: null }),
          set: async ({ value } = {}) => value ?? null,
          delete: async () => true,
          clear: async () => true
        }
      }
    }
  })
  await page.route('https://wake.atoll.chat/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/capabilities') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: '3.0.6', registration: { invite_required: false } })
      })
    }
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('/register/')
  await expect(page.locator('[data-testid="server-onboarding"]')).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(/\?next=%2Fregister%2F/)
  await page.locator('[data-testid="server-onboarding"] [data-instance-input="island"]').fill('wake')
  await page.locator('[data-testid="onboarding-connect"]').click()
  await expect(page).toHaveURL(/\/register\/(?:index\.html)?$/, { timeout: 15_000 })
  await waitForHydrated(page)
  await expect(page.locator('app-auth-register')).toBeVisible()
})

test('native settings server switch clears the session and reloads login on the new server @auth', async ({ page }) => {
  const capabilitiesUrls = []
  const okCapabilities = (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version: '3.0.6' })
  })
  await page.addInitScript(() => {
    if (sessionStorage.getItem('atoll_native_seeded')) return
    sessionStorage.setItem('atoll_native_seeded', '1')
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          get: async () => ({ value: null }),
          set: async ({ value } = {}) => value ?? null,
          delete: async () => true,
          clear: async () => true
        }
      }
    }
    localStorage.setItem('atoll_instance_origin', 'https://wake.atoll.chat')
    localStorage.setItem('atoll_session_token', 'test-session-token')
  })
  await page.route(/^https:\/\/(?:wake|forest)\.atoll\.chat\//, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/capabilities') {
      capabilitiesUrls.push(route.request().url())
      return okCapabilities(route)
    }
    if (url.origin === 'https://wake.atoll.chat' && url.pathname === '/api/v1/users/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'user-test', roles: [] })
      })
    }
    return route.fulfill({ status: 404, body: '' })
  })

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=instance')
  await expect(page.locator('settings-section-instance')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('settings-section-instance [data-action="switch-instance"]')).toBeVisible()
  await page.locator('settings-section-instance [data-action="switch-instance"]').click()
  const dialog = page.getByRole('region', { name: 'Server / Instance' })
  await expect(dialog).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Server / Instance' })).toHaveCount(0)
  await dialog.locator('[data-instance-input="island"]').fill('forest')
  await dialog.locator('[data-modal-confirm]').click()

  await expect.poll(() => page.evaluate(() => localStorage.getItem('atoll_instance_origin'))).toBe('https://forest.atoll.chat')
  await waitForHydrated(page)
  await expect(page.locator('.auth-instance-trigger')).toContainText('forest.atoll.chat')
  expect(await page.evaluate(() => localStorage.getItem('atoll_session_token'))).toBeNull()
  expect(capabilitiesUrls.some((url) => url.startsWith('https://wake.atoll.chat/api/v1/capabilities'))).toBe(true)
  expect(capabilitiesUrls.some((url) => url.startsWith('https://forest.atoll.chat/api/v1/capabilities'))).toBe(true)
})

test('auth login uses the flat surface, 48px inputs and password visibility toggle @auth @responsive', async ({ page }) => {
  await page.goto('/')
  await waitForHydrated(page)
  const card = await page.locator('app-auth-login .auth-card').evaluate((el) => {
    const css = getComputedStyle(el)
    return { border: css.borderTopWidth, shadow: css.boxShadow, background: css.backgroundColor }
  })
  expect(card).toEqual({ border: '0px', shadow: 'none', background: 'rgba(0, 0, 0, 0)' })

  const password = page.locator('app-auth-login input[name="password"]')
  const username = page.locator('app-auth-login input[name="username"]')
  const toggle = page.locator('app-auth-login ui-input[type="password"] .ui-input__reveal')
  expect(await password.evaluate((el) => getComputedStyle(el).height)).toBe('48px')
  expect(await password.evaluate((el) => el.required)).toBe(true)
  await expect(page.locator('app-auth-login ui-input[type="password"] .ui-input__required')).toBeVisible()
  await expect(page.locator('app-auth-login ui-input[name="username"] .ui-input__error')).toBeHidden()
  await expect(page.locator('app-auth-login ui-input[name="password"] .ui-input__error')).toBeHidden()
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.locator('app-auth-login ui-input[name="username"] .ui-input__error')).toHaveText('Enter your username')
  await expect(page.locator('app-auth-login ui-input[name="password"] .ui-input__error')).toHaveText('Enter your password')
  await username.fill('alice')
  await expect(page.locator('app-auth-login ui-input[name="username"] .ui-input__error')).toBeHidden()
  await expect(page.locator('app-auth-login ui-input[name="password"] .ui-input__error')).toBeVisible()
  await password.fill('hunter2-secret')
  await toggle.click()
  await expect(password).toHaveAttribute('type', 'text')
  await expect(password).toHaveValue('hunter2-secret')
  await expect(toggle).toHaveAttribute('aria-label', 'Hide password')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle.locator('ui-icon')).toHaveAttribute('name', 'eye-closed')
  await toggle.click()
  await expect(password).toHaveAttribute('type', 'password')
  await expect(password).toHaveValue('hunter2-secret')
})

test('register view supports choose-your-own, generate-one, accessible preference controls, rationale, reroll, and invite prefill @auth', async ({ page }) => {
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ altcha: { enabled: false }, username_oprf_enabled: true, registration: { invite_required: true } })
  }))
  let validatedBody = null
  await page.route('**/api/v1/invites/validate', (route) => {
    validatedBody = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, remaining_uses: 1, invite_ticket: 'ticket-1' })
    })
  })
  await page.goto('/register/?invite=INVITE42')
  await waitForHydrated(page)
  await expect(page.locator('app-auth-register')).toBeVisible()
  await expect(page.locator('input[name="invite"]')).toHaveValue('INVITE42')
  await expect(page.locator('input[name="username"]')).toBeHidden()
  await expect(page.getByText('Enter the invite code from your server admin to continue.')).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect.poll(() => validatedBody).toEqual({ code: 'INVITE42' })
  await expect(page.locator('input[name="username"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change invite code' })).toBeVisible()
  const preference = page.getByRole('radiogroup', { name: 'Username preference' })
  await expect(preference).toBeVisible()
  await expect(page.getByText('Username preference', { exact: true })).toBeVisible()
  await expect(page.getByText('Pick a name you’ll remember, or let Atoll generate a random one that isn’t tied to your identity.')).toBeVisible()
  const chooseOwn = page.getByRole('radio', { name: 'Choose your own' })
  const generateOne = page.getByRole('radio', { name: 'Generate one' })
  await expect(chooseOwn).toHaveAttribute('aria-checked', 'true')
  await expect(generateOne).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByText('Use a name you’ll recognize. Avoid personal details you don’t want in your login name.')).toBeVisible()

  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.locator('ui-input[name="username"] .ui-input__error')).toHaveText('Enter your username')
  await expect(page.locator('ui-input[name="password"] .ui-input__error')).toHaveText('Enter your password')
  await page.locator('input[name="username"]').fill('alice')
  await expect(page.locator('ui-input[name="username"] .ui-input__error')).toBeHidden()

  // Arrow keys move selection and focus within the preference radiogroup.
  await chooseOwn.focus()
  await page.keyboard.press('ArrowRight')
  await expect(generateOne).toBeFocused()
  await expect(generateOne).toHaveAttribute('aria-checked', 'true')
  await expect(chooseOwn).toHaveAttribute('aria-checked', 'false')
  await expect(page.locator('ui-input[name="username"] .ui-input__error')).toBeHidden()

  const style = page.getByRole('radiogroup', { name: 'Username style' })
  await expect(page.getByText('Username style', { exact: true })).toBeVisible()
  await expect(page.getByText('Ocean uses sea-inspired words; Forest uses woodland words.', { exact: true })).toBeVisible()
  const ocean = page.getByRole('radio', { name: 'Ocean' })
  const forest = page.getByRole('radio', { name: 'Forest' })
  await expect(ocean).toHaveAttribute('aria-checked', 'true')
  await expect(forest).toHaveAttribute('aria-checked', 'false')
  await ocean.focus()
  await page.keyboard.press('ArrowRight')
  await expect(forest).toBeFocused()
  await expect(forest).toHaveAttribute('aria-checked', 'true')
  await expect(ocean).toHaveAttribute('aria-checked', 'false')

  const why = page.locator('.username-why')
  const summary = why.locator('summary')
  await expect(why).not.toHaveAttribute('open', '')
  await summary.focus()
  await page.keyboard.press('Enter')
  await expect(why).toHaveAttribute('open', '')
  await expect(why).toContainText('A username is an identifier, not a secret:')
  await expect(why).toContainText('A server operator holding the username key can still test candidate usernames offline')
  await expect(why).toContainText('not to hide your account from the server operator')

  const candidates = page.locator('.candidate-list li')
  await expect(candidates).toHaveCount(5)
  const names = (await candidates.allTextContents()).map((text) => text.trim())
  expect(new Set(names).size).toBe(5)
  for (const name of names) {
    expect(name).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[1-9]\d{3}$/)
  }
  const firstBefore = names[0]
  await page.getByRole('button', { name: 'Reroll' }).click()
  await expect(candidates).toHaveCount(5)
  const rerolled = (await candidates.allTextContents()).map((text) => text.trim())
  expect(new Set(rerolled).size).toBe(5)
  expect(rerolled[0]).not.toEqual(firstBefore)
})

test('invite gate validates the code, explains expiry, and supports changing it @auth', async ({ page }) => {
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ altcha: { enabled: false }, username_oprf_enabled: true, registration: { invite_required: true } })
  }))
  let validatedBody = null
  await page.route('**/api/v1/invites/validate', (route) => {
    validatedBody = route.request().postDataJSON()
    const valid = validatedBody?.code === 'GOODCODE'
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(valid
        ? { valid: true, remaining_uses: 1, invite_ticket: 'ticket-good' }
        : { valid: false, reason: 'expired' })
    })
  })
  await page.goto('/register/')
  await waitForHydrated(page)
  await expect(page.locator('input[name="invite"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.locator('ui-input[name="invite"] .ui-input__error')).toHaveText('Enter your invite code')

  await page.locator('input[name="invite"]').fill('BADCODE')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.locator('ui-input[name="invite"] .ui-input__error')).toHaveText('This invite code has expired.')
  await expect(page.locator('input[name="username"]')).toBeHidden()

  await page.locator('input[name="invite"]').fill('GOODCODE')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.locator('input[name="username"]')).toBeVisible()
  await expect(page.locator('ui-input[name="invite"]')).toBeHidden()
  await page.getByRole('button', { name: 'Change invite code' }).click()
  await expect(page.locator('input[name="invite"]')).toBeVisible()
  await expect(page.locator('input[name="invite"]')).toHaveValue('GOODCODE')
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
})

test('register view omits the invite gate when capabilities say it is not required @auth', async ({ page }) => {
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ altcha: { enabled: false }, username_oprf_enabled: true, registration: { invite_required: false } })
  }))
  await page.goto('/register/')
  await waitForHydrated(page)
  await expect(page.locator('input[name="invite"]')).toBeHidden()
  await expect(page.locator('input[name="username"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change invite code' })).toBeHidden()
})

test('register invite errors are concise, linked to the invite field, and do not shift the submit button @auth @responsive', async ({ page }) => {
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ altcha: { enabled: false }, username_oprf_enabled: true, registration: { invite_required: true } })
  }))
  await page.route('**/api/v1/invites/validate', (route) => route.fulfill({
    status: 400,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'invalid json body: expected value at line 1 column 1' })
  }))
  await page.goto('/register/')
  await waitForHydrated(page)
  const invite = page.locator('input[name="invite"]')
  await invite.fill('BADCODE')
  const submitTop = () => page.locator('[data-testid="submit"]').evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
  const before = await submitTop()
  await page.getByRole('button', { name: 'Continue' }).click()
  const error = page.locator('#auth-register-message')
  await expect(error).toBeVisible()
  await expect(error).toHaveText('Could not check that invite code. Try again.')
  await expect(error).not.toContainText('json')
  expect(await invite.getAttribute('aria-describedby')).toContain('auth-register-message')
  const geometry = await page.evaluate(() => {
    const box = (selector) => {
      const r = document.querySelector(selector).getBoundingClientRect()
      return { x: r.x, top: r.top + window.scrollY, bottom: r.bottom + window.scrollY }
    }
    return {
      invite: box('input[name="invite"]'),
      error: box('#auth-register-message'),
      submit: box('[data-testid="submit"]')
    }
  })
  expect(Math.round(geometry.error.x)).toBe(Math.round(geometry.invite.x))
  expect(geometry.error.top).toBeGreaterThanOrEqual(geometry.invite.bottom)
  expect(geometry.error.bottom).toBeLessThanOrEqual(geometry.submit.top)
  expect(await submitTop()).toBe(before)
})

test('open registration puts ALTCHA directly before submit and reports details errors under password @auth @responsive', async ({ page }) => {
  const { blindEvaluate } = await import('../src/lib/oprf.js')
  const { bytesToBase64Url, base64UrlToBytes } = await import('../src/lib/auth/auth-client.js')
  const { ristretto255 } = await import('@noble/curves/ed25519.js')
  const { createHash } = await import('node:crypto')
  const SECRET = new Uint8Array(32).fill(7)
  const evaluate = (blinded) =>
    bytesToBase64Url(blindEvaluate(SECRET, ristretto255.Point.fromBytes(base64UrlToBytes(blinded))).toBytes())
  const salt = 'test-salt-'
  const targetChallenge = createHash('sha256').update(`${salt}1`).digest('hex')

  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ altcha: { enabled: true }, username_oprf_enabled: true, registration: { invite_required: false } })
  }))
  await page.route('**/api/v1/auth/register/challenge', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      parameters: { algorithm: 'SHA-256', salt, challenge: targetChallenge, maxnumber: 100 },
      signature: 'sig-test'
    })
  }))
  await page.route('**/api/v1/oprf/blind', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ evaluated: evaluate(route.request().postDataJSON().blinded) })
  }))
  await page.route('**/api/v1/auth/register/start', (route) => route.fulfill({
    status: 409,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'username_taken' })
  }))

  await page.goto('/register/')
  await waitForHydrated(page)
  await expect(page.locator('input[name="invite"]')).toBeHidden()
  await expect(page.locator('input[name="username"]')).toBeVisible()
  const geometry = () => page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(selector)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, top: r.top + window.scrollY, bottom: r.bottom + window.scrollY }
    }
    return {
      password: box('input[name="password"]'),
      error: box('#auth-register-message'),
      errorSlot: box('.auth-form__message-slot'),
      altcha: box('[data-testid="altcha"]'),
      submit: box('[data-testid="submit"]')
    }
  })
  const idle = await geometry()
  expect(idle.password.bottom).toBeLessThanOrEqual(idle.errorSlot.top)
  expect(idle.errorSlot.bottom).toBeLessThanOrEqual(idle.altcha.top)
  expect(idle.altcha.bottom).toBeLessThanOrEqual(idle.submit.top)
  expect(await page.locator('input[name="password"]').getAttribute('aria-describedby')).toContain('auth-register-message')

  await page.locator('input[name="username"]').fill('alice')
  await page.locator('input[name="password"]').fill('password123')
  await page.locator('[data-testid="altcha"]').click()
  await expect(page.locator('[data-testid="altcha"]')).toHaveText('Verified')
  await page.getByRole('button', { name: 'Create account' }).click()
  const error = page.locator('#auth-register-message')
  await expect(error).toBeVisible()
  await expect(error).toHaveText('That username is already taken. Try another.')
  await expect(error).not.toContainText('username_taken')
  const active = await geometry()
  expect(active.error.x).toBe(active.password.x)
  expect(active.error.top).toBeGreaterThanOrEqual(active.password.bottom)
  expect(active.error.bottom).toBeLessThanOrEqual(active.altcha.top)
  expect(active.submit.top).toBe(idle.submit.top)
})

test('login shows localized copy instead of raw invalid_credentials @auth', async ({ page }) => {
  const { blindEvaluate } = await import('../src/lib/oprf.js')
  const { bytesToBase64Url, base64UrlToBytes } = await import('../src/lib/auth/auth-client.js')
  const { ristretto255 } = await import('@noble/curves/ed25519.js')
  const SECRET = new Uint8Array(32).fill(7)
  const evaluate = (blinded) =>
    bytesToBase64Url(blindEvaluate(SECRET, ristretto255.Point.fromBytes(base64UrlToBytes(blinded))).toBytes())
  await page.route('**/api/v1/oprf/blind', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ evaluated: evaluate(route.request().postDataJSON().blinded) })
  }))
  await page.route('**/api/v1/auth/login/start', (route) => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'invalid_credentials' })
  }))
  await page.goto('/')
  await waitForHydrated(page)
  await page.locator('input[name="username"]').fill('alice')
  await page.locator('input[name="password"]').fill('wrong-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  const error = page.locator('#auth-login-message')
  await expect(error).toBeVisible()
  await expect(error).toHaveText('Invalid username or password')
  await expect(error).not.toContainText('invalid_credentials')
})

test('recover view validates password mismatch @auth', async ({ page }) => {
  await page.goto('/recover/')
  await waitForHydrated(page)
  await expect(page.locator('app-auth-recover')).toBeVisible()
  await page.locator('input[name="username"]').fill('alice')
  await page.locator('input[name="code"]').fill('AAAA-BBBB-CCCC-DDDD')
  await page.locator('input[name="newPassword"]').fill('new-secret-1')
  const missingUsername = page.locator('ui-input[name="username"] .ui-input__error')
  await expect(missingUsername).toBeHidden()
  await page.locator('input[name="confirmPassword"]').fill('different-secret')
  await page.locator('input[name="confirmPassword"]').blur()
  await expect(page.locator('ui-input[name="confirmPassword"] .ui-input__error')).toHaveText('Passwords do not match')
  await expect(missingUsername).toBeHidden()
  await page.getByRole('button', { name: 'Recover account' }).click()
  await expect(page.locator('ui-input[name="confirmPassword"] .ui-input__error')).toContainText('Passwords do not match')
  await expect(page.locator('input[name="confirmPassword"]')).toHaveAttribute('aria-invalid', 'true')
  await page.locator('input[name="confirmPassword"]').fill('new-secret-1')
  await expect(page.locator('ui-input[name="confirmPassword"] .ui-input__error')).toBeHidden()
})

test('recovery codes confirm the 3rd code before continuing @auth', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/recovery-codes/')
  await waitForHydrated(page)
  await expect(page.locator('app-auth-recovery-codes')).toBeVisible()
  const continueBtn = page.getByRole('button', { name: 'Continue to app' })
  await expect(continueBtn).toBeDisabled()
  const codeInputs = page.locator('.code-grid li ui-copy-field input')
  await expect(codeInputs).toHaveCount(8)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  const geometry = await page.locator('.code-grid li').evaluateAll((items) => items.map((li) => {
    const index = li.querySelector('.code-index').getBoundingClientRect()
    const input = li.querySelector('.ui-copy-field__control').getBoundingClientRect()
    const copy = li.querySelector('.ui-copy-field__button').getBoundingClientRect()
    return { indexRight: index.right, inputLeft: input.left, copyLeft: copy.left, inputRight: input.right, rowBottom: li.getBoundingClientRect().bottom }
  }))
  for (const row of geometry) {
    expect(row.indexRight).toBeLessThanOrEqual(row.inputLeft + 1)
    expect(row.copyLeft).toBeGreaterThanOrEqual(row.inputLeft)
    expect(row.inputRight).toBeLessThanOrEqual(360)
  }
  for (let i = 1; i < geometry.length; i += 1) expect(geometry[i].rowBottom).toBeGreaterThan(geometry[i - 1].rowBottom)
  const thirdCode = await codeInputs.nth(2).inputValue()
  expect(thirdCode).toMatch(/^[0-9A-Z]{4}(?:-[0-9A-Z]{4}){4}$/)
  const thirdCopy = page.locator('.code-grid li .ui-copy-field__button').nth(2)
  await expect(thirdCopy).toHaveAttribute('aria-label', 'Copy code 3')
  await thirdCopy.click()
  await expect(thirdCopy).toHaveAttribute('aria-label', 'Code 3 copied')
  await expect(thirdCopy.locator('ui-icon')).toHaveAttribute('name', 'check-circle')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(thirdCode.replace(/-/g, ''))
  await codeInputs.nth(2).click()
  expect(await codeInputs.nth(2).evaluate((input) => input.selectionStart === 0 && input.selectionEnd === input.value.length)).toBe(true)
  await page.locator('#recovery-confirm').fill(thirdCode.replace(/-/g, ' ').toLowerCase())
  await expect(continueBtn).toBeEnabled()
  await page.locator('#recovery-confirm').fill('0000-0000-0000-0000-0000')
  await expect(continueBtn).toBeDisabled()
  await expect(page.locator('[data-testid="confirm-error"]')).toHaveText("Code doesn't match. Check your saved codes.")
})

test('username save explains the warning, requires the matching tail, copies/downloads and clears the pending gate @auth', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await page.evaluate(() => {
    sessionStorage.setItem('atoll_pending_username', 'coral-quiet-dolphin-lagoon-4729')
    sessionStorage.setItem('atoll_pending_recovery_codes', JSON.stringify(['AAAA-BBBB-CCCC-DDDD']))
  })
  await page.goto('/username-save/')
  await waitForHydrated(page)
  await expect(page.locator('app-auth-username-save')).toBeVisible()
  await expect(page.locator('.save-username')).toHaveText('coral-quiet-dolphin-lagoon-4729')
  await expect(page.locator('.save-warning')).toContainText('only time')

  // Copy writes the generated username to the clipboard and updates the action.
  const copyBtn = page.locator('[data-testid="copy"]')
  await copyBtn.click()
  await expect(copyBtn).toHaveText('Copied')
  await expect(page.locator('.save-helper')).toBeHidden()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('coral-quiet-dolphin-lagoon-4729')

  // Download writes a text file containing the username.
  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-testid="download"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('atoll-username.txt')
  expect(await readFile(await download.path(), 'utf8')).toContain('coral-quiet-dolphin-lagoon-4729')
  await expect(page.locator('[data-testid="download"]')).toHaveText('Downloaded')

  const continueBtn = page.locator('[data-testid="continue"]')
  await expect(continueBtn).toBeDisabled()
  await page.locator('#username-confirm').fill('wrong-tail-123')
  await expect(page.locator('[data-testid="confirm-error"]')).toBeVisible()
  await page.locator('#username-confirm').fill('lagoon-4729')
  await expect(page.locator('[data-testid="confirm-error"]')).toBeHidden()
  await expect(continueBtn).toBeEnabled()

  await continueBtn.click()
  await page.waitForURL(/\/recovery-codes\//)
  expect(await page.evaluate(() => sessionStorage.getItem('atoll_pending_username'))).toBeNull()
})

test('account state shows deleted/disabled states and start over returns to the auth gate @auth @responsive', async ({ page }) => {
  await page.goto('/account/?state=deleted')
  await expect(page.locator('app-auth-account-state')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Account deleted' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start over' })).toBeVisible()
  await page.evaluate(() => localStorage.setItem('atoll_device_id', 'device-test'))

  await page.getByRole('button', { name: 'Start over' }).click()
  await page.waitForURL((url) => url.pathname === '/')
  await expect(page.locator('app-auth-login')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('atoll_device_id'))).toBeNull()

  await page.goto('/account/?state=disabled')
  await expect(page.getByRole('heading', { name: 'Account disabled' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start over' })).toBeHidden()
})

test('app shell renders rail-host and surface-host with core.chat active by default @shell @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.goto('/app/')
  await expect(page.locator('rail-host')).toBeVisible()
  await expect(page.locator('surface-host')).toBeVisible()

  await expect(page.locator('rail-host .rail-host')).toHaveAttribute('data-mode', isMobile ? 'bottom' : 'rail')

  // Rail items render from registry (core.admin hidden for non-admin users)
  await expect(page.locator('[data-rail-id="core.chat"]')).toBeVisible()
  if (isMobile) {
    // The bottom bar prioritises the main surfaces, in this order.
    await expect(page.locator('rail-host .rail__nav > [data-rail-id]')).toHaveCount(3)
    const ids = await page.locator('rail-host .rail__nav > *').evaluateAll((items) =>
      items.map((item) => item.dataset.railId ?? item.dataset.action)
    )
    expect(ids).toEqual(['core.chat', 'core.calls', 'core.media', 'rail-more'])
    await page.locator('[data-action="rail-more"]').click()
    await expect(page.locator('[data-rail-id="core.settings"]')).toBeVisible()
    await expect(page.locator('[data-rail-id="core.links"]')).toBeVisible()
  } else {
    await expect(page.locator('[data-rail-id="core.media"]')).toBeVisible()
    await expect(page.locator('[data-rail-id="core.settings"]')).toBeVisible()
    const [navBox, chatBox, settingsBox] = await Promise.all([
      page.locator('rail-host .rail__nav').boundingBox(),
      page.locator('[data-rail-id="core.chat"]').boundingBox(),
      page.locator('[data-rail-id="core.settings"]').boundingBox()
    ])
    expect(settingsBox.y).toBeGreaterThan(chatBox.y + chatBox.height + 80)
    expect(Math.abs((settingsBox.y + settingsBox.height) - (navBox.y + navBox.height))).toBeLessThanOrEqual(2)
  }
  await expect(page.locator('[data-rail-id="core.documents"]')).toHaveCount(0)
  await expect(page.locator('[data-rail-id="core.admin"]')).toHaveCount(0)

  // All rail icons use solid bold glyphs.
  await expect(page.locator('[data-rail-id="core.chat"] ui-icon')).toHaveAttribute('variant', 'bold')
  await expect(page.locator('[data-rail-id="core.calls"] ui-icon')).toHaveAttribute('variant', 'bold')
  await expect(page.locator('[data-rail-id="core.chat"] ui-icon svg.solar')).toHaveClass(/solar-chat-round-line-bold(?:\s|$)/)
  await expect(page.locator('[data-rail-id="core.calls"] ui-icon svg.solar')).toHaveClass(/solar-phone-bold(?:\s|$)/)
  const activeRailStyles = await page.locator('[data-rail-id="core.chat"]').evaluate((el) => {
    const item = getComputedStyle(el)
    const icon = getComputedStyle(el.querySelector('.rail__icon'))
    const dot = getComputedStyle(el, '::before')
    return {
      borderInlineStart: item.borderInlineStartWidth,
      iconBg: icon.backgroundColor,
      dotContent: dot.content,
      dotWidth: dot.width,
      dotHeight: dot.height,
      dotBg: dot.backgroundColor
    }
  })
  expect(parseFloat(activeRailStyles.borderInlineStart)).toBe(0)
  if (isMobile) {
    expect(activeRailStyles.dotContent).toBe('none')
    expect(activeRailStyles.iconBg).toBe('rgba(0, 0, 0, 0)')
  } else {
    expect(activeRailStyles.iconBg).not.toBe('rgba(0, 0, 0, 0)')
    expect(activeRailStyles.dotContent).not.toBe('none')
    expect(activeRailStyles.dotWidth).toBe('6px')
    expect(activeRailStyles.dotHeight).toBe('6px')
    expect(activeRailStyles.dotBg).not.toBe('rgba(0, 0, 0, 0)')
  }
  const inactiveIconBg = await page.locator('[data-rail-id="core.calls"] .rail__icon').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(inactiveIconBg).toBe('rgba(0, 0, 0, 0)')
  if (isMobile) {
    // The bottom bar keeps its labels under the icons.
    await expect(page.locator('[data-rail-id="core.chat"]')).toContainText('Chat')
  } else {
    // The sidebar drops the label into a hover/focus tooltip and fills the
    // active icon.
    await page.locator('[data-rail-id="core.chat"]').hover()
    await expect(page.locator('.floating-tooltip')).toContainText('Chat')
    await page.mouse.move(0, 0)
    await expect(page.locator('.floating-tooltip')).toHaveCount(0)
  }

  // Default core.chat surfaces mount dynamically with slot-host
  await expect(page.locator('chat-room-list')).toBeAttached()
  const chatBrand = page.locator('chat-room-list h1.chat-conversation-list__brand')
  const chatLogo = page.locator('chat-room-list svg.chat-conversation-list__logo')
  await expect(chatBrand).toHaveAttribute('aria-label', 'Chats')
  await expect(chatLogo).toBeVisible()
  await expect(chatLogo.locator('path.chat-conversation-list__logo-base')).toHaveCount(1)
  await expect(chatLogo.locator('path.chat-conversation-list__logo-accent')).toHaveCount(1)
  const brandMetrics = await chatLogo.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const probe = document.createElement('span')
    probe.style.color = 'var(--color-text-primary)'
    const accent = document.createElement('span')
    accent.style.color = 'var(--color-accent-text)'
    document.body.append(probe, accent)
    const styles = {
      base: getComputedStyle(el.querySelector('.chat-conversation-list__logo-base')).fill,
      accent: getComputedStyle(el.querySelector('.chat-conversation-list__logo-accent')).fill,
      expectedBase: getComputedStyle(probe).color,
      expectedAccent: getComputedStyle(accent).color
    }
    probe.remove()
    accent.remove()
    return {
      width: rect.width,
      height: rect.height,
      styles,
      overflow: document.documentElement.scrollWidth - innerWidth,
      right: rect.right
    }
  })
  expect(Math.abs(brandMetrics.height - 24)).toBeLessThanOrEqual(1)
  expect(brandMetrics.width).toBeGreaterThan(100)
  expect(brandMetrics.styles.base).toBe(brandMetrics.styles.expectedBase)
  expect(brandMetrics.styles.accent).toBe(brandMetrics.styles.expectedAccent)
  expect(brandMetrics.right).toBeLessThanOrEqual(page.viewportSize().width + 1)
  expect(brandMetrics.overflow).toBeLessThanOrEqual(1)
  await expect(page.locator('chat-detail-view')).toBeAttached()
  await expect(page.locator('chat-thread-view')).toBeAttached()
  await expect(page.locator('chat-composer-bar')).toBeAttached()
  await expect(page.locator('slot-host[name="chat.roomBanner"]')).toBeAttached()
  // With no rooms, the list pane owns the empty state and the detail pane
  // stays a neutral blank surface without duplicate copy or actions.
  await expect(page.locator('chat-thread-view')).toBeHidden()
  await expect(page.locator('chat-room-header')).toBeHidden()
  await expect(page.locator('chat-composer-bar')).toBeHidden()
  const listEmpty = page.locator('chat-room-list util-empty-state[slot="empty"]')
  await expect(listEmpty).toBeVisible()
  await expect(listEmpty).toHaveAttribute('variant', 'empty')
  await expect(listEmpty).toContainText('No chats yet')
  await expect(listEmpty).toContainText('Create a chat or join with an invite link.')
  await expect(listEmpty.locator('[slot="action"]')).toHaveText('Create chat')
  const chatCreate = page.locator('chat-room-list [data-action="create-room"]')
  await expect(chatCreate).toHaveClass(/c-btn--primary/)
  await expect(chatCreate).toContainText('Create chat')
  await expect(chatCreate.locator('ui-icon')).toHaveAttribute('name', 'chat-round-add')
  await expect(chatCreate.locator('ui-icon')).toHaveAttribute('size', 'sm')
  await expect(page.locator('chat-room-list ui-search-bar')).toBeHidden()
  await expect(page.locator('chat-detail-view [data-testid="chat-detail-empty"]')).toHaveCount(0)
  await expect(page.locator('chat-detail-view [data-testid="chat-detail-missing"]')).toBeHidden()
  const emptyIcon = await listEmpty.locator('ui-icon .ui-icon').boundingBox()
  expect(Math.round(emptyIcon?.width ?? 0)).toBe(48)
  expect(Math.round(emptyIcon?.height ?? 0)).toBe(48)
  if (!isMobile) await expect(page.locator('.surface-host__detail')).toBeVisible()
})

test('desktop rail pins utilities at the bottom and scrolls primary entries on short viewports @shell', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop rail only')
  await page.setViewportSize({ width: 1440, height: 260 })
  await openApp(page, '/app/')
  await expect(page.locator('rail-host .rail-host')).toHaveAttribute('data-mode', 'rail')
  await expect(page.locator('[data-rail-id="core.chat"]')).toBeVisible()
  await expect(page.locator('[data-rail-id="core.settings"]')).toBeVisible()
  const metrics = await page.evaluate(() => {
    const nav = document.querySelector('rail-host .rail__nav').getBoundingClientRect()
    const primary = document.querySelector('rail-host .rail__nav-primary')
    const bottom = document.querySelector('rail-host .rail__nav-bottom')
    const bottomRect = bottom.getBoundingClientRect()
    const settings = document.querySelector('[data-rail-id="core.settings"]').getBoundingClientRect()
    return {
      navBottom: nav.bottom,
      bottomBottom: bottomRect.bottom,
      settingsBottom: settings.bottom,
      primaryOverflow: getComputedStyle(primary).overflowY,
      scrollable: primary.scrollHeight > primary.clientHeight
    }
  })
  expect(metrics.primaryOverflow).toBe('auto')
  expect(metrics.scrollable).toBe(true)
  expect(Math.abs(metrics.settingsBottom - metrics.navBottom)).toBeLessThanOrEqual(1)
  expect(Math.abs(metrics.bottomBottom - metrics.navBottom)).toBeLessThanOrEqual(1)
})

test('empty chat list explains how to start and opens room creation @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  const listEmpty = page.locator('chat-room-list util-empty-state[slot="empty"]')
  await expect(listEmpty).toBeVisible()
  await expect(listEmpty).toContainText('No chats yet')
  await expect(listEmpty).toContainText('Create a chat or join with an invite link.')
  const create = listEmpty.locator('[slot="action"]')
  await expect(create).toHaveText('Create chat')
  await create.click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('First Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(listEmpty).toBeHidden()
  await expect(page.locator('chat-detail-view [data-testid="chat-detail-missing"]')).toBeHidden()
  await expect(page.locator('chat-thread-view util-empty-state')).toContainText('This is the beginning of the room.')
  await expect(page.locator('chat-room-header h2')).toHaveText('First Room')
})

test('missing chat deep link shows the detail error with a back action @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/?rail=core.chat&list=chats&detail=chat&id=missing-room')
  const missing = page.locator('chat-detail-view [data-testid="chat-detail-missing"]')
  await expect(missing).toBeVisible()
  await expect(missing).toHaveAttribute('variant', 'error')
  await expect(missing).toHaveAttribute('heading', 'Conversation not found')
  await expect(missing.locator('ui-icon')).toHaveAttribute('name', 'danger-triangle')
  const action = missing.locator('button.util-empty__action')
  await expect(action).toHaveText('Back to chats')
  await action.click()
  await expect(page.locator('chat-room-list util-empty-state[slot="empty"]')).toBeVisible()
  await expect(missing).toBeHidden()
  if (isMobile) await expect(page.locator('.surface-host__list')).toBeVisible()
})

test('portrait tablet uses the compact mobile shell with chevron back and hidden video call @shell @chat', async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1112 })
  await openApp(page, '/app/')
  const rail = page.locator('rail-host .rail-host')
  await expect(rail).toHaveAttribute('data-mode', 'bottom')
  await expect(page.locator('[data-rail-id="core.chat"]')).toBeVisible()
  const back = page.locator('[data-action="mobile-back"]')
  await expect(back).toBeHidden()

  await createRoom(page, 'Portrait Tablet Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Portrait Tablet Room')
  await expect(back).toBeVisible()
  await expect(back.locator('ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
  await expect(page.locator('[data-action="room-video-call"]')).toBeHidden()
  await expect(page.locator('[data-action="room-voice-call"]')).toBeVisible()
  await expect(page.locator('.surface-host__list')).toBeHidden()
  await expect(page.locator('.surface-host__detail')).toBeVisible()
  const avatar = page.locator('chat-room-header .chat-room-header__avatar')
  await expect(avatar).toBeVisible()
  await expect(avatar).toContainText('PO')

  // Rotating a tablet back to landscape restores the wider layout and hides
  // the mobile-only back control.
  await page.setViewportSize({ width: 1112, height: 834 })
  await expect(back).toBeHidden()
  await expect(page.locator('[data-action="room-video-call"]')).toBeVisible()
  await expect(page.locator('.surface-host__list')).toBeVisible()
})

test('native status bar follows light, dark and dark-surface themes @shell @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    window.__statusBarStyles = []
    window.__statusBarOverlays = []
    window.Capacitor = {
      Plugins: {
        StatusBar: {
          setStyle: async ({ style }) => { window.__statusBarStyles.push(style) },
          setOverlaysWebView: async ({ overlay }) => { window.__statusBarOverlays.push(overlay) }
        }
      }
    }
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))

  // Auth pages initialise the global appearance controller too.
  await page.goto('/')
  await expect(page.locator('app-auth-login')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__statusBarStyles.at(-1))).toBe('LIGHT')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light')

  await page.evaluate(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.goto('/app/')
  await expect(page.locator('rail-host .rail-host')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__statusBarStyles.at(-1))).toBe('LIGHT')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system')
  const themeColors = () => page.evaluate(() =>
    [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.content))
  await expect.poll(themeColors).toEqual(['#FFFFFF', '#FFFFFF'])
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system')
  await expect.poll(themeColors).toEqual(['#1A1A1A', '#1A1A1A'])
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect.poll(themeColors).toEqual(['#FFFFFF', '#FFFFFF'])
  const setTheme = (theme) => page.evaluate((value) => {
    document.querySelector('surface-host')._resolvedClientContext.settings.set('theme', value)
  }, theme)

  // An explicit dark theme switches to light status-bar icons.
  await setTheme('dark')
  await expect.poll(() => page.evaluate(() => window.__statusBarStyles.at(-1))).toBe('DARK')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark')
  await expect.poll(themeColors).toEqual(['#1A1A1A', '#1A1A1A'])

  // A dark full-screen surface updates the style even under the light theme.
  await setTheme('light')
  await expect.poll(() => page.evaluate(() => window.__statusBarStyles.at(-1))).toBe('LIGHT')
  await page.evaluate(() => {
    const cover = document.createElement('div')
    cover.id = 'status-bar-dark-surface'
    cover.style.cssText = 'position:fixed;inset:0;background:#111;color-scheme:dark;z-index:99999'
    document.body.appendChild(cover)
    window.dispatchEvent(new CustomEvent('atoll:surface-changed'))
  })
  await expect.poll(() => page.evaluate(() => window.__statusBarStyles.at(-1))).toBe('DARK')
  await page.evaluate(() => {
    document.getElementById('status-bar-dark-surface')?.remove()
    window.dispatchEvent(new CustomEvent('atoll:surface-changed'))
  })
  await expect.poll(() => page.evaluate(() => window.__statusBarStyles.at(-1))).toBe('LIGHT')

  // The transparent overlap is configured explicitly.
  expect(await page.evaluate(() => window.__statusBarOverlays)).toContain(true)
})

test('room messages support send, react, edit with history, and reply @chat @responsive', async ({ page }, testInfo) => {
  test.slow()
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  // The saved appearance is applied at boot, not only from the settings view.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system')

  await createRoom(page, 'Engineering')
  // On mobile, creating a room drills straight into the detail thread and hides bottom nav
  await expect(page.locator('chat-room-header h2')).toHaveText('Engineering')
  const back = page.locator('[data-action="mobile-back"]')
  const avatar = page.locator('chat-room-header .chat-room-header__avatar')
  await expect(avatar).toBeVisible()
  await expect(avatar).toContainText('EN')
  expect(await avatar.evaluate((el) => {
    const title = document.querySelector('chat-room-header h2')
    return Boolean(title && (el.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING))
  })).toBe(true)
  const voiceCall = page.locator('[data-action="room-voice-call"]')
  const videoCall = page.locator('[data-action="room-video-call"]')
  await expect(voiceCall).toBeVisible()
  if (isMobile) {
    await expect(back).toBeVisible()
    await expect(back.locator('ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
    // The chevron shares the heading row instead of adding a separate bar.
    const [backBox, avatarBox, titleBox] = await Promise.all([
      back.boundingBox(),
      avatar.boundingBox(),
      page.locator('chat-room-header h2').boundingBox()
    ])
    expect(backBox.y).toBeLessThan(titleBox.y + titleBox.height)
    expect(backBox.y + backBox.height).toBeGreaterThan(titleBox.y)
    expect(backBox.x + backBox.width).toBeLessThanOrEqual(avatarBox.x + 1)
    expect(avatarBox.x + avatarBox.width).toBeLessThanOrEqual(titleBox.x + 1)
    await expect(page.locator('rail-host .rail-host')).toBeHidden()
    await expect(videoCall).toBeHidden()
  } else {
    await expect(back).toBeHidden()
    await expect(videoCall).toBeVisible()
    await expect(page.locator('chat-room-list button', { hasText: 'Engineering' })).toBeVisible()
  }

  // A new room starts with the shared empty state.
  await expect(page.locator('chat-thread-view util-empty-state')).toContainText('This is the beginning of the room.')

  // Send a normal message, react, edit, and reply
  const composerInput = page.locator('chat-composer-bar textarea')
  await composerInput.fill('Hello extension chat!')
  await composerInput.press('Enter')
  const firstMsg = page.locator('.chat-msg', { hasText: 'Hello extension chat!' })
  await expect(firstMsg).toBeVisible()
  await expect(page.locator('chat-thread-view util-empty-state')).toHaveCount(0)
  if (isMobile) {
    // Wrapped message actions must not make the thread scroll sideways.
    const overflow = await page.locator('.chat-thread__messages').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  }

  await expect(firstMsg.locator('.chat-msg__actions [data-action]')).toHaveCount(2)
  const reactButton = firstMsg.locator('[data-action="react-msg"]')
  await expect(reactButton).not.toHaveAttribute('aria-pressed')
  await expect(reactButton).toHaveAttribute('aria-label', 'React')
  await expect(reactButton.locator('ui-icon')).toHaveAttribute('name', 'smile-circle')
  await expect(reactButton.locator('ui-icon')).toHaveAttribute('variant', 'bold')
  await reactFromQuickMenu(page, firstMsg)
  const reactionBadge = firstMsg.locator('[data-reaction-badge]')
  await expect(reactionBadge).toBeVisible()
  await expect(firstMsg.locator('[data-reaction-emoji="👍"]')).toContainText('👍 1')
  // Own reactions are highlighted and name the reactors.
  await expect(firstMsg.locator('[data-reaction-emoji="👍"]')).toHaveAttribute('data-by-me', 'true')
  await expect(firstMsg.locator('[data-reaction-emoji="👍"]')).toHaveAttribute('title', /You/)
  await expect(reactButton.locator('ui-icon')).toHaveAttribute('variant', 'bold')

  // The badge floats attached to the bubble's bottom edge without colliding
  // with the next row, and opens the who-reacted surface.
  const [bubbleBox, badgeBox] = await Promise.all([firstMsg.boundingBox(), reactionBadge.boundingBox()])
  expect(badgeBox.y).toBeLessThan(bubbleBox.y + bubbleBox.height)
  expect(badgeBox.y + badgeBox.height).toBeGreaterThan(bubbleBox.y + bubbleBox.height)
  await reactionBadge.click()
  const reactionDetails = page.locator('chat-reaction-details')
  await expect(reactionDetails).toBeVisible()
  if (isMobile) await expect(page.locator('ui-sheet').last()).toBeVisible()
  const thumbsGroup = reactionDetails.locator('.reaction-details__group', { has: page.locator('[data-reaction-emoji="👍"]') })
  await expect(thumbsGroup.locator('.reaction-details__toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(thumbsGroup.locator('.reaction-details__reactor[data-self="true"]')).toContainText('You')
  // Toggling from the who-reacted surface removes the reaction and closes it.
  await thumbsGroup.locator('.reaction-details__toggle').click()
  await expect(firstMsg.locator('[data-reaction-badge]')).toHaveCount(0)
  await expect(reactionDetails).toHaveCount(0)

  await chooseMessageAction(page, firstMsg, 'Edit')
  await expect(page.locator('[data-composer-mode="edit"]')).toBeVisible()
  await composerInput.fill('Hello edited chat!')
  await composerInput.press('Enter')
  const editedMsg = page.locator('.chat-msg', { hasText: 'Hello edited chat!' })
  await expect(editedMsg.locator('[data-message-edited="true"]')).toHaveText('(edited)')

  // The local edit history modal lists the previous version
  await chooseMessageAction(page, editedMsg, 'Show original')
  const historyDialog = page.getByRole('dialog', { name: 'Edit history' })
  await expect(historyDialog).toBeVisible()
  await expect(historyDialog).toContainText('Hello extension chat!')
  await expect(historyDialog).toContainText('Original')
  await expect(historyDialog.locator('[data-version-current="true"]')).toContainText('Hello edited chat!')
  await expect(historyDialog).toContainText('Current')
  await historyDialog.locator('[data-modal-confirm]').click()

  await chooseMessageAction(page, editedMsg, 'Reply')
  await expect(page.locator('[data-composer-mode="reply"]')).toBeVisible()
  // Escape cancels the reply context.
  await composerInput.press('Escape')
  await expect(page.locator('[data-composer-mode="reply"]')).toHaveCount(0)
  await chooseMessageAction(page, editedMsg, 'Reply')
  await expect(page.locator('[data-composer-mode="reply"]')).toBeVisible()
  await composerInput.fill('Sounds great!')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'Sounds great!' }).locator('[data-reply-quote]')).toContainText('Hello edited chat!')

  // On mobile, <- Back returns to the room list and restores bottom nav
  if (isMobile) {
    await page.locator('[data-action="mobile-back"]').click()
    await expect(page.locator('chat-room-list button', { hasText: 'Engineering' })).toBeVisible()
    await expect(page.locator('rail-host .rail-host')).toBeVisible()
  }
})

test('the slash palette filters and inserts commands, and local messages dismiss and clear @chat @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/')
  await createRoom(page, 'Commands')
  const composerInput = page.locator('chat-composer-bar textarea')

  // Open slash palette and verify core + extension commands
  await composerInput.fill('/')
  await expect(page.locator('[data-command-name="help"]')).toBeVisible()
  await expect(page.locator('[data-command-name="roll"]')).toBeVisible()

  // Arrow keys move the active row (headers are skipped) and Enter inserts
  // the command instead of sending. Escaping with `//` keeps the text.
  const palette = page.locator('chat-composer-bar .composer-palette')
  const activeName = () => palette.locator('[role="option"][aria-selected="true"]').getAttribute('data-command-name')
  await expect(palette.locator('[role="option"][aria-selected="true"]')).toHaveCount(1)
  const firstActive = await activeName()
  await composerInput.press('ArrowDown')
  const secondActive = await activeName()
  expect(secondActive).not.toBe(firstActive)
  await composerInput.press('ArrowUp')
  await expect(palette.locator('[role="option"][aria-selected="true"]')).toHaveAttribute('data-command-name', firstActive)
  expect(await palette.getAttribute('aria-activedescendant')).toBe(`cmd-${firstActive}`)

  await composerInput.fill('/xyz')
  await expect(palette).toContainText('No commands match.')

  await composerInput.fill('//roll')
  await expect(palette).toBeHidden()

  // Prefix filtering + Enter inserts the command with a trailing space.
  await composerInput.fill('/he')
  await expect(palette.locator('[data-command-name="help"]')).toBeVisible()
  await expect(palette.locator('[data-command-name="roll"]')).toHaveCount(0)
  await expect(palette.locator('[role="option"][aria-selected="true"]')).toHaveAttribute('data-command-name', 'help')
  await composerInput.press('Enter')
  await expect(composerInput).toHaveValue('/help ')

  // Execute /roll 2 and dismiss the resulting local message
  await composerInput.fill('/roll 2')
  await composerInput.press('Enter')
  const localMsg = page.locator('.chat-local-msg').first()
  await expect(localMsg).toContainText('Rolled 2 dice:')
  await expect(localMsg.locator('[data-dismiss-local] ui-icon')).toHaveAttribute('variant', 'bold')
  await localMsg.locator('[data-dismiss-local]').click()
  await expect(page.locator('.chat-local-msg')).toHaveCount(0)

  // Execute /roll twice, then bulk clear all local messages in the room
  await composerInput.fill('/roll')
  await composerInput.press('Enter')
  await composerInput.fill('/roll')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-local-msg')).toHaveCount(2)

  // ArrowUp/ArrowDown walk the command history in the empty composer
  await composerInput.press('ArrowUp')
  await expect(composerInput).toHaveValue('/roll')
  await composerInput.press('ArrowUp')
  await expect(composerInput).toHaveValue('/roll 2')
  await composerInput.press('ArrowDown')
  await expect(composerInput).toHaveValue('/roll')
  await composerInput.press('ArrowDown')
  await expect(composerInput).toHaveValue('')
  const clearLocalBtn = page.locator('[data-action="clear-local"]')
  await expect(clearLocalBtn).toHaveAttribute('aria-label', 'Clear local')
  await expect(clearLocalBtn.locator('ui-icon')).toHaveAttribute('name', 'broom')
  await clearLocalBtn.click()
  await expect(page.locator('.chat-local-msg')).toHaveCount(0)
})

test('core slash commands report live state, cycle the theme and leave the room @chat @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.goto('/app/')

  // Create a room first: on mobile the composer only exists in the thread.
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Leave Me')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Leave Me')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))

  const composer = page.locator('chat-composer-bar textarea')

  // /whoami reads the live session instead of a fixed string.
  await composer.fill('/whoami')
  await composer.press('Enter')
  const whoami = page.locator('.chat-local-msg').last()
  await expect(whoami).toContainText('Who am I')
  await expect(whoami).toContainText('User ID')
  await expect(whoami).toContainText('user-test')
  await expect(whoami).toContainText('74657374')

  // /status reports real plugin state (no socket is connected in tests).
  await composer.fill('/status')
  await composer.press('Enter')
  const status = page.locator('.chat-local-msg').last()
  await expect(status).toContainText('Status')
  await expect(status).toContainText('Connection')
  await expect(status).toContainText('Waiting to send')

  // /theme applies an explicit mode, then cycles from it.
  await composer.fill('/theme dark')
  await composer.press('Enter')
  await expect(page.locator('.chat-local-msg').last()).toContainText('Theme: dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await composer.fill('/theme')
  await composer.press('Enter')
  await expect(page.locator('.chat-local-msg').last()).toContainText('Theme: system')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system')

  // /leave hides the room and falls back to the remaining room.
  let leaveUrl = ''
  await page.route(/\/api\/v1\/rooms\/[^/]+\/leave$/, (route) => {
    leaveUrl = route.request().url()
    return route.fulfill({ status: 204, body: '' })
  })
  await composer.fill('/leave')
  await composer.press('Enter')
  await expect.poll(() => page.evaluate(() => new URLSearchParams(location.search).get('id'))).not.toBe(roomId)
  expect(leaveUrl).toContain(`/rooms/${roomId}/leave`)
  await expect(page.locator('chat-room-list button', { hasText: 'Leave Me' })).toHaveCount(0)
})

test('screen lock covers the app after the configured timeout @security @responsive', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.goto('/app/')

  // Enable the lock with the shortest timeout through the real settings UI.
  await clickRail(page, 'core.settings', testInfo.project.name === 'mobile')
  await page.locator('[data-settings-section="privacy"]').click()
  // Notification previews are enabled by default and can be disabled here.
  await expect(page.locator('[data-setting-key="notificationPreviews"] [role="switch"]')).toHaveAttribute('aria-checked', 'true')
  await page.locator('[data-setting-key="notificationPreviews"]').click()
  await expect(page.locator('[data-setting-key="notificationPreviews"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await page.locator('[data-setting-key="screenLock"]').click()
  await page.locator('[data-setting-key="screenLockTimeout"]').selectOption('1')

  // Control the clock, then background and foreground the app.
  await page.evaluate(() => {
    const realNow = Date.now
    let skew = 0
    Date.now = () => realNow() + skew
    window.__advanceClock = (ms) => { skew += ms }
  })
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await page.evaluate(() => window.__advanceClock(61_000))
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(page.locator('[data-testid="screen-lock"]')).toBeVisible()

  // A short absence does not lock once the previous one is cleared.
  await page.reload()
  await page.evaluate(() => {
    const realNow = Date.now
    let skew = 0
    Date.now = () => realNow() + skew
    window.__advanceClock = (ms) => { skew += ms }
  })
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await page.evaluate(() => window.__advanceClock(1_000))
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(page.locator('[data-testid="screen-lock"]')).toBeHidden()
})

test('boot connects the realtime socket to the capabilities websocket @realtime', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    window.__wsUrls = []
    // A stub transport makes the connect attempt observable in the static suite.
    window.WebSocket = class {
      constructor(url) { window.__wsUrls.push(String(url)); this.readyState = 0 }
      addEventListener() {}
      send() {}
      close() {}
    }
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: '3.0.6',
      websocket: { url: 'wss://ws.atoll.test', protocol: 'pusher-v7', app_key: 'app1' }
    })
  }))
  await page.goto('/app/')
  await expect.poll(() => page.evaluate(() => window.__wsUrls)).toEqual([
    'wss://ws.atoll.test/app/app1?protocol=7&client=atoll-web'
  ])
})

test('an incompatible server major version halts the app with a notice @shell', async ({ page }) => {
  const capabilities = (version) => (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version, websocket: { protocol: 'pusher-v7' } })
  })

  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route('**/api/v1/capabilities', capabilities('99.0.0'))
  await page.goto('/app/')
  const notice = page.locator('.surface-host__incompatible')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('99.0.0')

  // A compatible server leaves the shell alone.
  await page.unroute('**/api/v1/capabilities')
  await page.route('**/api/v1/capabilities', capabilities('3.0.6'))
  await page.reload()
  await expect(notice).toBeHidden()
})

test('markdown message bodies render the supported subset and strip raw HTML @chat', async ({ page }) => {
  await page.addInitScript(() => {
    window.__openedLinks = []
    window.open = (url, target, features) => { window.__openedLinks.push({ url, target, features }); return null }
  })
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Markdown Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Markdown Room')

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('**bold** *italic* ~~strike~~ `code` [link](https://example.com)')
  await composer.press('Enter')

  const body = page.locator('chat-message-body').last()
  await expect(body.locator('strong')).toHaveText('bold')
  await expect(body.locator('em')).toHaveText('italic')
  await expect(body.locator('del')).toHaveText('strike')
  await expect(body.locator('code')).toHaveText('code')
  const link = body.locator('a')
  await expect(link).toHaveAttribute('href', 'https://example.com')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  // Clicking goes through the platform bridge, not the webview.
  // A real mouse click can land on the thread chrome; trigger the anchor's
  // own click event instead (the handler is a plain delegated listener).
  await link.evaluate((el) => el.click())
  // The handler loads the bridge chunk before opening, so poll.
  await expect.poll(() => page.evaluate(() => window.__openedLinks)).toEqual([
    { url: 'https://example.com/', target: '_blank', features: 'noopener,noreferrer' }
  ])

  await composer.fill('> quoted text')
  await composer.press('Enter')
  const quote = page.locator('chat-message-body blockquote').last()
  await expect(quote).toHaveText('quoted text')
  expect(await quote.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('0px')

  await composer.fill('hello <img src=x onerror="window.__markdownXss = true"> world')
  await composer.press('Enter')
  const sanitized = page.locator('chat-message-body').last()
  await expect(sanitized).toContainText('hello')
  await expect(sanitized.locator('img')).toHaveCount(0)
  expect(await page.evaluate(() => window.__markdownXss)).toBeUndefined()
})

test('mentioning a room member renders a pill and avoids code spans @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Mentions Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Mentions Room')

  await page.route(/\/api\/v1\/rooms\/[^/]+\/members$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([
      { user_id: 'u-alex', display_name: 'Alex' },
      { user_id: 'u-bob', display_name: 'Bob' }
    ])
  }))

  const composer = page.locator('chat-composer-bar textarea')
  const popover = page.locator('composer-bar .composer-mentions, chat-composer-bar #mention-listbox')

  // Inside an inline code span, @ is not a mention trigger.
  await composer.fill('`@Al')
  await expect(popover).toBeHidden()
  await composer.fill('')

  await composer.fill('@')
  await expect(popover).toBeVisible()
  await expect(popover.locator('[role="option"]')).toHaveCount(2)

  await composer.fill('@Al')
  await expect(popover.locator('[role="option"]')).toHaveCount(1)
  await expect(popover).toContainText('Alex')

  await composer.press('Enter')
  await expect(composer).toHaveValue('@Alex ')
  await expect(popover).toBeHidden()

  await composer.fill('@Alex hello there')
  await composer.press('Enter')
  const pill = page.locator('chat-thread-view .chat-mention').last()
  await expect(pill).toHaveText('@Alex')
  await expect(pill).toHaveAttribute('aria-label', 'Mention of Alex')
})

test('the member list groups roles and kicks a member @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Member Roles Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))

  const members = [
    { type: 'user', user_id: 'u-owner', role: 'owner', display_name: 'Alice Owner' },
    { type: 'user', user_id: 'u-mod', role: 'moderator' },
    { type: 'user', user_id: 'u-member', role: 'member' },
    { type: 'bot', bot_id: 'bot-1', display_name: 'Helper Bot' }
  ]
  let releaseMembers
  const membersGate = new Promise((resolve) => { releaseMembers = resolve })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, async (route) => {
    await membersGate
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ members, next_cursor: null })
    })
  })
  let deletedUrl = ''
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members\/[^/]+$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.continue()
    deletedUrl = route.request().url()
    return route.fulfill({ status: 204, body: '' })
  })

  await openApp(page, `/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=room-members`)
  const dialog = page.getByRole('dialog', { name: 'Room members' })
  await expect(dialog).toBeVisible()
  // The loading spinner is visible while the member request is in flight.
  await expect(dialog.locator('ui-spinner')).toBeVisible()
  releaseMembers()
  await expect(dialog.locator('.members-group')).toHaveText(['Owners', 'Moderators', 'Members', 'Apps'])
  await expect(dialog.locator('ui-spinner')).toBeHidden()

  // Role chips for owners, moderators and bots; members have no chip.
  await expect(dialog.locator('.member-row', { hasText: 'Alice Owner' })).toContainText('Owner')
  await expect(dialog.locator('.member-row', { hasText: '@u-mod' })).toContainText('Moderator')
  await expect(dialog.locator('.member-row', { hasText: 'Helper Bot' })).toContainText('App')
  await expect(dialog.locator('.member-row', { hasText: '@member' })).not.toContainText('Member')

  // The unknown member can be removed; the owner row cannot.
  const ownerRow = dialog.locator('.member-row', { hasText: 'Alice Owner' })
  await expect(ownerRow.locator('[data-action="member-actions"]')).toHaveCount(0)
  const memberRow = dialog.locator('.member-row', { hasText: '@member' })
  await memberRow.locator('[data-action="member-actions"]').click()
  await memberRow.locator('[data-action="kick-member"]').click()
  await expect(memberRow.locator('.member-confirm')).toBeVisible()
  await memberRow.locator('[data-action="confirm-kick"]').click()

  await expect(memberRow).toHaveCount(0)
  await expect(dialog.locator('[role="status"]')).toContainText('Removed')
  expect(deletedUrl).toContain(`/rooms/${roomId}/members/u-member`)
})

test('room privacy toggles persist and owner retention changes PATCH the room @chat @responsive', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Privacy Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))

  // Members feed the default composite avatar in the profile block.
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      members: [
        { type: 'user', user_id: 'u-a', role: 'owner' },
        { type: 'user', user_id: 'u-b', role: 'member' }
      ],
      next_cursor: null
    })
  }))

  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  const modalPadding = await dialog.evaluate((el) => {
    const css = getComputedStyle(el)
    return { top: parseFloat(css.paddingTop), right: parseFloat(css.paddingRight), bottom: parseFloat(css.paddingBottom), left: parseFloat(css.paddingLeft) }
  })
  expect(modalPadding.top).toBeGreaterThanOrEqual(16)
  expect(modalPadding.right).toBeGreaterThanOrEqual(16)
  expect(modalPadding.bottom).toBeGreaterThanOrEqual(16)
  expect(modalPadding.left).toBeGreaterThanOrEqual(16)
  const roomSettingsTitle = await dialog.locator('.ui-modal__title').boundingBox()
  expect(roomSettingsTitle.x).toBeGreaterThanOrEqual(8)
  expect(roomSettingsTitle.y).toBeGreaterThanOrEqual(8)

  // Profile block: room name and the composite avatar.
  await expect(dialog.locator('.room-settings__profile-name')).toHaveText('Privacy Room')
  const profileAvatar = dialog.locator('.room-settings__profile-avatar')
  await expect(profileAvatar).toBeVisible()
  await expect(profileAvatar).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/)

  // Presentation (client spec §7.4.4): a right-anchored drawer on desktop,
  // a centered modal on tablet/mobile.
  const viewport = page.viewportSize()
  await expect(page.locator('surface-host .surface-host__overlay')).toHaveAttribute('data-presentation', 'drawer')
  const box = await dialog.boundingBox()
  if (!testInfo.project.name.includes('mobile') && viewport.width >= 1024) {
    expect(box.x + box.width).toBeGreaterThan(viewport.width - 40)
    expect(box.height).toBeGreaterThan(viewport.height * 0.9)
  } else {
    expect(box.width).toBeLessThanOrEqual(560)
  }

  // Per-room privacy defaults follow the global settings (both on). The
  // switch role lives on the control inside the ui-switch host.
  const switchOf = (locator) => locator.locator('[role="switch"]')
  const privacyPage = await openRoomPage(page, 'privacy')
  const readToggle = privacyPage.locator('[data-action="room-read-receipts"]')
  const typingToggle = privacyPage.locator('[data-action="room-typing-indicators"]')
  await expect(readToggle).toBeVisible()
  await expect(switchOf(readToggle)).toHaveAttribute('aria-checked', 'true')
  await expect(switchOf(typingToggle)).toHaveAttribute('aria-checked', 'true')
  await readToggle.click()
  await typingToggle.click()
  await expect(switchOf(readToggle)).toHaveAttribute('aria-checked', 'false')
  await expect(switchOf(typingToggle)).toHaveAttribute('aria-checked', 'false')
  await backRoomPage(page)

  // Notification previews default to on and keep a per-room override.
  const notificationsPage = await openRoomPage(page, 'notifications')
  const previewsToggle = notificationsPage.locator('[data-action="room-previews"]')
  await expect(switchOf(previewsToggle)).toHaveAttribute('aria-checked', 'true')
  await previewsToggle.click()
  await expect(switchOf(previewsToggle)).toHaveAttribute('aria-checked', 'false')
  await backRoomPage(page)

  // Media & storage is per-user: auto-download toggles and the usage summary.
  const mediaPage = await openRoomPage(page, 'media')
  const autoPhotos = mediaPage.locator('[data-action="auto-download"][data-kind="photos"]')
  await expect(switchOf(autoPhotos)).toHaveAttribute('aria-checked', 'false')
  await autoPhotos.click()
  await expect(switchOf(autoPhotos)).toHaveAttribute('aria-checked', 'true')
  await expect(mediaPage).toContainText('Media & storage')
  await expect(mediaPage).toContainText('Stored:')
  await mediaPage.getByRole('button', { name: 'Clear cached media' }).click()
  await expect(mediaPage).toContainText('Cleared')
  await backRoomPage(page)
  await dialog.getByRole('button', { name: 'Done' }).click()

  // Reopening the room keeps the per-room values.
  await page.locator('[data-action="room-settings"]').click()
  await expect(dialog).toBeVisible()
  const privacyReopen = await openRoomPage(page, 'privacy')
  await expect(switchOf(privacyReopen.locator('[data-action="room-read-receipts"]'))).toHaveAttribute('aria-checked', 'false')
  await expect(switchOf(privacyReopen.locator('[data-action="room-typing-indicators"]'))).toHaveAttribute('aria-checked', 'false')
  await backRoomPage(page)
  const notificationsReopen = await openRoomPage(page, 'notifications')
  await expect(switchOf(notificationsReopen.locator('[data-action="room-previews"]'))).toHaveAttribute('aria-checked', 'false')
  await backRoomPage(page)
  const mediaReopen = await openRoomPage(page, 'media')
  await expect(switchOf(mediaReopen.locator('[data-action="auto-download"][data-kind="photos"]'))).toHaveAttribute('aria-checked', 'true')
  await backRoomPage(page)

  // Owner retention: preview and apply go through the documented endpoints.
  await page.route(`**/api/v1/rooms/${roomId}/retention/preview`, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ messages_affected: 3, attachments_affected: 1 })
  }))
  const retentionPage = await openRoomPage(page, 'retention')
  let patchBody = null
  await page.route(/\/api\/v1\/rooms\/[^/]+$/, (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    patchBody = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        room_id: roomId,
        metadata_version: 1,
        retention_days: 30,
        effective_message_retention_days: 30
      })
    })
  })

  await retentionPage.locator('select[name="retentionDays"]').selectOption('30')
  await expect(retentionPage.locator('select[name="retentionDays"]')).toHaveValue('30')
  await retentionPage.locator('[data-action="preview-retention"]').click()
  await expect(retentionPage).toContainText('3 messages and 1 attachments would be removed')
  await retentionPage.locator('[data-action="save-retention"]').click()
  await expect(retentionPage).toContainText('Retention updated to 30 days')
  expect(patchBody).toEqual({ retention_days: 30 })
})

test('room creation puts people first, derives the name and uses the responsive modal @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  // The back button only exists while mobile shows a detail pane.
  const backIfVisible = async () => {
    const back = page.locator('[data-action="mobile-back"]')
    if (!(await back.isVisible().catch(() => false))) return
    await back.click({ timeout: 2_000 }).catch(() => {})
  }
  // A deterministic OPRF: the server-side secret is fixed and evaluated
  // locally, so usernames resolve to stable lookup tokens without a backend.
  const { blindEvaluate, hashToGroup } = await import('../src/lib/oprf.js')
  const { bytesToBase64Url, base64UrlToBytes, resolveUsernameKeys } = await import('../src/lib/auth/auth-client.js')
  const { ristretto255 } = await import('@noble/curves/ed25519.js')
  const SECRET = new Uint8Array(32).fill(7)
  const evaluate = (blinded) =>
    bytesToBase64Url(blindEvaluate(SECRET, ristretto255.Point.fromBytes(base64UrlToBytes(blinded))).toBytes())
  const fakeOprfFetch = async (_url, options) => ({
    ok: true,
    status: 200,
    json: async () => ({ evaluated: evaluate(JSON.parse(options.body).blinded) })
  })
  const tokens = {}
  for (const name of ['alex', 'bob', 'carol', 'dave']) {
    tokens[(await resolveUsernameKeys(name, fakeOprfFetch)).lookupToken] = `u-${name}`
  }

  await page.route('**/api/v1/oprf/blind', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ evaluated: evaluate(route.request().postDataJSON().blinded) })
  }))
  await page.route('**/api/v1/users/lookup', (route) => {
    const userId = tokens[route.request().postDataJSON()?.username_token]
    return route.fulfill({
      status: userId ? 200 : 404,
      contentType: 'application/json',
      body: JSON.stringify(userId ? { user_id: userId } : { error: 'not_found' })
    })
  })

  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  const dialog = page.locator('chat-room-create')
  const surface = dialog.locator('ui-modal .ui-modal')
  await expect(dialog.locator('ui-modal [role="dialog"]')).toBeVisible()

  // Phone fullscreen has a top-right Close X and a single fixed primary action;
  // wider centered dialogs keep the normal action stack with bottom Cancel.
  if (isMobile) {
    await expect(dialog.locator('.ui-modal__scrim')).toHaveAttribute('data-presentation', 'fullscreen')
    await expect(dialog.locator('.ui-modal__close')).toBeVisible()
    await expect(dialog.locator('.ui-modal__close')).toHaveAttribute('aria-label', 'Close')
    await expect(dialog.locator('.ui-modal__actions .c-btn--secondary')).toBeHidden()
  } else {
    await expect(dialog.locator('.ui-modal__scrim')).toHaveAttribute('data-presentation', 'modal')
    await expect(dialog.locator('.ui-modal__close')).toBeHidden()
    await expect(dialog.locator('.ui-modal__actions .c-btn--secondary')).toBeVisible()
  }
  await expect(surface).toBeVisible()

  const confirm = dialog.locator('[data-modal-confirm]')
  const memberInput = dialog.locator('[data-testid="member-search"] input')
  const chip = (name) => dialog.locator('.room-create__member[data-user-id]', { hasText: name })
  const addMember = async (name) => {
    await memberInput.fill(name)
    await dialog.locator('[data-action="add-member"]').click()
    await expect(chip(name)).toBeVisible()
  }

  // People first: the search field owns initial focus and the collapsed room
  // name field is not shown. With nobody added the primary names the outcome.
  await expect(memberInput).toBeFocused()
  const memberInputBox = await memberInput.boundingBox()
  expect(memberInputBox.height).toBeGreaterThanOrEqual(48)
  await expect(confirm).toHaveText('Create empty chat')
  const disclose = dialog.locator('[data-testid="disclosure-trigger"]')
  const nameField = dialog.locator('ui-input[data-room-name] input')
  await expect(nameField).toBeHidden()
  await expect(dialog.locator('.room-create__invite')).toBeVisible()

  // An unknown username reports an actionable error and adds nothing.
  await memberInput.fill('ghost')
  await dialog.locator('[data-action="add-member"]').click()
  await expect(dialog.locator('ui-input[name="room-create-username"] .ui-input__error')).toContainText('No user found')
  await expect(dialog.locator('.room-create__member')).toHaveCount(0)

  await addMember('alex')
  // Exactly one peer is a 1:1 conversation: customization and invites are hidden.
  await expect(dialog.locator('ui-disclosure')).toBeHidden()
  await expect(dialog.locator('.room-create__invite')).toBeHidden()
  await expect(confirm).toHaveText('Create chat')

  await addMember('bob')
  await expect(disclose).toContainText('alex + bob')
  await expect(dialog.locator('.room-create__invite')).toBeVisible()
  await expect(nameField).toBeHidden()
  await disclose.click()
  await expect(nameField).toBeVisible()
  await expect(nameField).toHaveValue('alex + bob')

  // Duplicate usernames are rejected.
  await memberInput.fill('alex')
  await dialog.locator('[data-action="add-member"]').click()
  await expect(dialog.locator('ui-input[name="room-create-username"] .ui-input__error')).toContainText('already')
  await expect(dialog.locator('.room-create__member')).toHaveCount(2)

  // Adding another person updates the untouched default name, but never steals
  // focus into the advanced name field.
  await addMember('carol')
  await expect(nameField).toHaveValue('alex + bob + 2')
  await expect(nameField).not.toBeFocused()

  // Manual edits persist; reset restores the generated default.
  await nameField.fill('Design Team')
  await expect(dialog.locator('[data-action="reset-room-name"]')).toBeVisible()
  await dialog.locator('[data-action="reset-room-name"]').click()
  await expect(nameField).toHaveValue('alex + bob + 2')

  // Remove one chip again, then re-add it, and create with the derived name.
  await chip('carol').locator('button').click()
  await expect(dialog.locator('.room-create__member')).toHaveCount(2)
  await addMember('carol')
  await confirm.click()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('alex + bob + 2')

  // The failed invites surface as a banner; Escape dismisses it.
  const banner = page.locator('notification-host notification-banner')
  await expect(banner).toHaveCount(1, { timeout: 15_000 })
  await expect(banner.locator('.notification-banner__dismiss')).toHaveAttribute('aria-label', 'Dismiss notification')
  const bannerBorder = await banner.locator('.notification-banner').evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      leftWidth: style.borderLeftWidth,
      topWidth: style.borderTopWidth,
      leftColor: style.borderLeftColor,
      topColor: style.borderTopColor
    }
  })
  expect(bannerBorder.leftWidth).toBe(bannerBorder.topWidth)
  expect(bannerBorder.leftColor).toBe(bannerBorder.topColor)
  await page.keyboard.press('Escape')
  await expect(banner).toHaveCount(0)

  // Invite-link option: hidden for a direct room, available for a group, and
  // checking it creates the room straight into the invite overlay.
  if (isMobile) await backIfVisible()
  await page.locator('[data-action="create-room"]').click()
  await addMember('alex')
  await expect(dialog.locator('.room-create__invite')).toBeHidden()
  await addMember('bob')
  await expect(dialog.locator('.room-create__invite')).toBeVisible()
  await dialog.locator('.room-create__invite input').check()
  await confirm.click()
  await expect(page.getByRole('dialog', { name: 'Room invites' })).toBeVisible({ timeout: 15_000 })
})

test('room creation commits a pending username and supports empty rooms @chat', async ({ page }) => {
  const { blindEvaluate, hashToGroup } = await import('../src/lib/oprf.js')
  const { bytesToBase64Url, base64UrlToBytes, resolveUsernameKeys } = await import('../src/lib/auth/auth-client.js')
  const { ristretto255 } = await import('@noble/curves/ed25519.js')
  const SECRET = new Uint8Array(32).fill(8)
  const evaluate = (blinded) =>
    bytesToBase64Url(blindEvaluate(SECRET, ristretto255.Point.fromBytes(base64UrlToBytes(blinded))).toBytes())
  const fakeOprfFetch = async (_url, options) => ({
    ok: true,
    status: 200,
    json: async () => ({ evaluated: evaluate(JSON.parse(options.body).blinded) })
  })
  const token = (await resolveUsernameKeys('alex', fakeOprfFetch)).lookupToken
  await page.route('**/api/v1/oprf/blind', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ evaluated: evaluate(route.request().postDataJSON().blinded) })
  }))
  await page.route('**/api/v1/users/lookup', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ user_id: route.request().postDataJSON()?.username_token === token ? 'u-alex' : 'u-other' })
  }))

  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  const dialog = page.locator('chat-room-create')
  const memberInput = dialog.locator('[data-testid="member-search"] input')
  await memberInput.fill('alex')
  await expect(dialog.locator('.room-create__member')).toHaveCount(0)
  await dialog.locator('[data-modal-confirm]').click()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('alex')

  // Cancel the failed-invite banner, then create an empty room.
  const banner = page.locator('notification-host notification-banner')
  if (await banner.isVisible().catch(() => false)) await page.keyboard.press('Escape')
  const back = page.locator('[data-action="mobile-back"]')
  if (await back.isVisible().catch(() => false)) await back.click()
  await page.locator('[data-action="create-room"]').click()
  await expect(dialog.locator('[data-modal-confirm]')).toHaveText('Create empty chat')
  await dialog.locator('[data-modal-confirm]').click()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('New chat')
})

test('room creation locks the modal while creating @chat', async ({ page }) => {
  await openApp(page, '/app/')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/v1/rooms', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await gate
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'failed' })
    })
  })
  await page.locator('[data-action="create-room"]').click()
  const dialog = page.locator('chat-room-create')
  const confirm = dialog.locator('[data-modal-confirm]')
  await expect(confirm).toHaveText('Create empty chat')
  await confirm.click()
  await expect(confirm).toHaveText('Creating chat…')
  await expect(confirm).toBeDisabled()
  await expect(dialog.locator('ui-modal .ui-modal__actions .c-btn--secondary')).toBeDisabled()
  await expect(dialog.locator('ui-modal .ui-modal')).toHaveAttribute('aria-busy', 'true')
  await page.keyboard.press('Escape')
  await expect(dialog.locator('ui-modal [role="dialog"]')).toBeVisible()
  release()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
})

test('leaving and deleting a room require confirmation @chat @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Confirmation Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  let leaveCalls = 0
  let deleteCalls = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/leave$/, (route) => {
    leaveCalls += 1
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ outcome: 'left' })
    })
  })
  await page.route(/\/api\/v1\/rooms\/[^/]+$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.continue()
    deleteCalls += 1
    return route.fulfill({ status: 204, body: '' })
  })

  // Leave: the first click only asks, cancel keeps the room.
  await openRoomPage(page, 'danger')
  await page.locator('[data-action="open-room-delete"]').click()
  const dialog = page.getByRole('dialog', { name: 'Leave or delete room' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Confirmation Room')
  await dialog.locator('[data-action="leave"]').click()
  await expect(dialog.locator('[data-action="confirm-leave"]')).toBeVisible()
  await dialog.locator('[data-action="cancel-leave"]').click()
  await expect(dialog.locator('[data-action="confirm-leave"]')).toBeHidden()
  expect(leaveCalls).toBe(0)

  await dialog.locator('[data-action="leave"]').click()
  await dialog.locator('[data-action="confirm-leave"]').click()
  await expect(dialog).toHaveCount(0)
  expect(leaveCalls).toBe(1)
  // The room is hidden but its local history is kept.
  await expect(page.locator('chat-room-list button', { hasText: 'Confirmation Room' })).toHaveCount(0)

  // Delete (owner): type-to-confirm.
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Delete Me Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  await openRoomPage(page, 'danger')
  await page.locator('[data-action="open-room-delete"]').click()
  const deleteDialog = page.getByRole('dialog', { name: 'Leave or delete room' })
  await deleteDialog.locator('[data-modal-confirm]').click()
  const confirmBtn = deleteDialog.locator('[data-action="confirm-delete"]')
  await expect(confirmBtn).toBeDisabled()
  await deleteDialog.locator('input[aria-label="This deletes the room for everyone. Type the room name to confirm."]').fill('Delete Me Roo')
  await expect(confirmBtn).toBeDisabled()
  await deleteDialog.locator('input[aria-label="This deletes the room for everyone. Type the room name to confirm."]').fill('Delete Me Room')
  await expect(confirmBtn).toBeEnabled()
  await confirmBtn.click()
  await expect(deleteDialog).toHaveCount(0)
  expect(deleteCalls).toBe(1)
  await expect(page.locator('chat-room-list button', { hasText: 'Delete Me Room' })).toHaveCount(0)
})

test('room settings applies accessible per-room chat themes and persists them @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  const createRoom = async (name) => {
    await page.locator('[data-action="create-room"]').click()
    await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
    await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
    await page.locator('chat-room-create [data-modal-confirm]').click()
    await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('chat-room-header h2')).toHaveText(name)
  }
  await createRoom('Theme Room')
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await createRoom('Other Theme Room')
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await page.locator('chat-room-list').getByRole('button', { name: 'Theme Room', exact: true }).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Theme Room')

  const detail = page.locator('chat-detail-view .chat-detail-view')
  const thread = page.locator('chat-thread-view .chat-thread__messages')
  const openSettings = async () => {
    await page.locator('[data-action="room-settings"]').click()
    const dialog = page.getByRole('dialog', { name: 'Room settings' })
    await expect(dialog).toBeVisible()
    return dialog
  }
  const readTheme = async () => page.evaluate(() => {
    const root = document.querySelector('chat-detail-view .chat-detail-view')
    const messages = document.querySelector('chat-thread-view .chat-thread__messages')
    const header = document.querySelector('chat-detail-view .chat-chrome--top')
    const composer = document.querySelector('chat-detail-view .chat-chrome--bottom')
    const rootStyle = getComputedStyle(root)
    return {
      theme: root.dataset.chatTheme,
      surface0: rootStyle.getPropertyValue('--color-surface-0').trim(),
      backgroundImage: getComputedStyle(messages).backgroundImage,
      headerBg: getComputedStyle(header).backgroundColor,
      composerBg: getComputedStyle(composer).backgroundColor
    }
  })

  await expect(detail).toHaveAttribute('data-chat-theme', 'default')
  const defaults = await readTheme()
  expect(defaults.backgroundImage).toContain('/assets/wallpaper/default_light.webp')
  expect(defaults.backgroundImage).not.toContain('linear-gradient')

  let dialog = await openSettings()
  let customize = await openRoomPage(page, 'customize')
  const group = customize.getByRole('radiogroup', { name: 'Chat theme' })
  await expect(group).toBeVisible()
  await expect(group.getByRole('radio')).toHaveCount(8)
  await expect(customize.locator('[data-theme-id="default"]')).toHaveAttribute('aria-checked', 'true')
  await expect(customize.locator('[data-theme-id="default"]')).toHaveAttribute('tabindex', '0')
  await expect(customize.locator('[data-theme-id="ocean"]')).toHaveAttribute('tabindex', '-1')

  // Keyboard radiogroup navigation updates selection and focus.
  await customize.locator('[data-theme-id="default"]').focus()
  await page.keyboard.press('ArrowRight')
  await expect(customize.locator('[data-theme-id="ocean"]')).toBeFocused()
  await expect(customize.locator('[data-theme-id="ocean"]')).toHaveAttribute('aria-checked', 'true')
  await expect(detail).toHaveAttribute('data-chat-theme', 'ocean')
  const ocean = await readTheme()
  expect(ocean.backgroundImage).toContain('linear-gradient')
  expect(ocean.surface0).not.toBe(defaults.surface0)
  expect(ocean.headerBg).not.toBe(defaults.headerBg)
  expect(ocean.composerBg).not.toBe(defaults.composerBg)

  // Every preset applies its own background treatment.
  for (const id of ['forest', 'dusk', 'sunrise', 'midnight', 'blossom']) {
    await dialog.locator(`[data-theme-id="${id}"]`).click()
    await expect(detail).toHaveAttribute('data-chat-theme', id)
    await expect(dialog.locator(`[data-theme-id="${id}"]`)).toHaveAttribute('aria-checked', 'true')
    expect((await readTheme()).backgroundImage).toContain('linear-gradient')
  }
  await customize.locator('[data-theme-id="plain"]').click()
  await expect(detail).toHaveAttribute('data-chat-theme', 'plain')
  expect((await readTheme()).backgroundImage).toBe('none')
  await page.keyboard.press('Home')
  await expect(customize.locator('[data-theme-id="default"]')).toBeFocused()
  await expect(detail).toHaveAttribute('data-chat-theme', 'default')

  // Choose Forest for this room only.
  await customize.locator('[data-theme-id="forest"]').click()
  await expect(detail).toHaveAttribute('data-chat-theme', 'forest')
  await backRoomPage(page)
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(thread).toBeVisible()

  // A different room keeps its default; reopening the first room restores Forest.
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await page.locator('chat-room-list button', { hasText: 'Other Theme Room' }).click()
  await expect(detail).toHaveAttribute('data-chat-theme', 'default')
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await page.locator('chat-room-list').getByRole('button', { name: 'Theme Room', exact: true }).click()
  await expect(detail).toHaveAttribute('data-chat-theme', 'forest')

  // Reopening settings shows the persisted selection.
  dialog = await openSettings()
  customize = await openRoomPage(page, 'customize')
  await expect(customize.locator('[data-theme-id="forest"]')).toHaveAttribute('aria-checked', 'true')
  await expect(customize.locator('[data-theme-id="forest"]')).toHaveAttribute('tabindex', '0')
  await backRoomPage(page)
  await dialog.getByRole('button', { name: 'Done' }).click()
})

test('room theme applies to chat-owned floating surfaces while app dialogs stay neutral @chat @responsive', async ({ page }, testInfo) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Floating Theme Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Floating Theme Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('themed floating surface target')
  await composer.press('Enter')
  const message = page.locator('.chat-msg', { hasText: 'themed floating surface target' }).last()
  await expect(message).toBeVisible()

  await page.locator('[data-action="room-settings"]').click()
  const settings = page.getByRole('dialog', { name: 'Room settings' })
  await expect(settings).toBeVisible()
  const customize = await openRoomPage(page, 'customize')
  await customize.locator('[data-theme-id="ocean"]').click()
  const detail = page.locator('chat-detail-view .chat-detail-view')
  await expect(detail).toHaveAttribute('data-chat-theme', 'ocean')
  await backRoomPage(page)
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(settings).toHaveCount(0)
  const detailTokens = await detail.evaluate((el) => {
    const css = getComputedStyle(el)
    return { surface0: css.getPropertyValue('--color-surface-0').trim(), text: css.getPropertyValue('--color-text-primary').trim() }
  })

  const assertThemedSurface = async (locator) => {
    await expect(locator).toHaveAttribute('data-chat-theme', 'ocean')
    const tokens = await locator.evaluate((el) => {
      const css = getComputedStyle(el)
      return { surface0: css.getPropertyValue('--color-surface-0').trim(), text: css.getPropertyValue('--color-text-primary').trim() }
    })
    expect(tokens).toEqual(detailTokens)
  }

  // Composer emoji picker (picker on desktop/tablet, sheet wrapper on mobile).
  await page.locator('chat-composer-bar [data-action="emoji"]').click()
  const composerPicker = page.locator('chat-emoji-picker')
  await expect(composerPicker.locator('emoji-picker')).toBeVisible({ timeout: 15_000 })
  await assertThemedSurface(composerPicker)
  if (testInfo.project.name === 'mobile') await assertThemedSurface(page.locator('ui-sheet').last())
  await page.keyboard.press('Escape')
  await expect(composerPicker).toHaveCount(0)

  // Reaction picker.
  await chooseMessageAction(page, message, 'React')
  const reactionPicker = page.locator('chat-emoji-picker')
  await expect(reactionPicker.locator('emoji-picker')).toBeVisible({ timeout: 15_000 })
  await assertThemedSurface(reactionPicker)
  await page.keyboard.press('Escape')
  await expect(reactionPicker).toHaveCount(0)

  // Who-reacted surface opened from the floating reaction badge.
  await reactFromQuickMenu(page, message)
  const reactionBadge = message.locator('[data-reaction-badge]')
  await expect(reactionBadge).toBeVisible()
  await reactionBadge.click()
  const reactionDetails = page.locator('chat-reaction-details')
  await expect(reactionDetails).toBeVisible()
  await assertThemedSurface(reactionDetails)
  if (testInfo.project.name === 'mobile') await assertThemedSurface(page.locator('ui-sheet').last())
  await page.keyboard.press('Escape')
  await expect(reactionDetails).toHaveCount(0)

  // Message action menu/sheet.
  await message.click({ button: 'right' })
  const menu = page.locator('ui-menu[role="menu"]').last()
  await expect(menu).toBeVisible()
  await assertThemedSurface(menu)
  if (testInfo.project.name === 'mobile') await assertThemedSurface(page.locator('ui-sheet').last())
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // Global app dialogs remain on the neutral app theme, not the room theme.
  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate((el) => Boolean(el.closest('[data-chat-theme]')))).toBe(false)
  const dialogTokens = await dialog.evaluate((el) => {
    const css = getComputedStyle(el)
    return { surface0: css.getPropertyValue('--color-surface-0').trim(), text: css.getPropertyValue('--color-text-primary').trim() }
  })
  expect(dialogTokens).not.toEqual(detailTokens)
  await dialog.getByRole('button', { name: 'Done' }).click()
})

test('custom chat themes keep incoming and outgoing message text readable in light and dark modes @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Theme Contrast Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Theme Contrast Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Theme contrast message')
  await composer.press('Enter')
  const ownMessage = page.locator('.chat-msg--own', { hasText: 'Theme contrast message' }).last()
  await expect(ownMessage).toBeVisible()
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()
  const detail = page.locator('chat-detail-view .chat-detail-view')

  const setAppearance = (mode) => page.evaluate((value) => {
    document.querySelector('surface-host')._resolvedClientContext.settings.set('theme', value)
  }, mode)
  const setRoomTheme = (theme) => page.evaluate(({ value, id }) => {
    document.querySelector('surface-host')._resolvedClientContext.preferences.set(`room:theme:${id}`, value)
  }, { value: theme, id: roomId })
  const readBubbles = () => page.evaluate(() => {
    const thread = document.querySelector('.chat-thread__content')
    const incoming = document.createElement('article')
    incoming.className = 'chat-msg'
    incoming.dataset.testIncoming = 'true'
    const incomingBody = document.createElement('div')
    incomingBody.className = 'chat-msg__body'
    const incomingText = document.createElement('span')
    incomingText.textContent = 'Incoming contrast sample'
    incomingBody.appendChild(incomingText)
    incoming.appendChild(incomingBody)
    thread?.appendChild(incoming)
    const own = [...document.querySelectorAll('.chat-msg--own')].find((el) => el.textContent.includes('Theme contrast message'))
    const ownBody = own?.querySelector('.chat-msg__body')
    const ownText = ownBody?.querySelector('span') ?? ownBody
    const incomingStyle = getComputedStyle(incoming)
    const probeTranscript = (bubble) => {
      const warning = document.createElement('div')
      warning.className = 'chat-msg__transcript-warning'
      const warningText = document.createElement('span')
      warningText.className = 'chat-msg__transcript-warning-text'
      warningText.textContent = 'Warning contrast sample'
      warning.appendChild(warningText)
      const card = document.createElement('div')
      card.className = 'chat-msg__transcript-card'
      const cardText = document.createElement('p')
      cardText.className = 'chat-msg__transcript-text'
      cardText.textContent = 'Transcript contrast sample'
      card.appendChild(cardText)
      bubble.append(warning, card)
      const result = {
        warningFg: getComputedStyle(warningText).color,
        warningBg: getComputedStyle(warning).backgroundColor,
        transcriptFg: getComputedStyle(cardText).color,
        transcriptBg: getComputedStyle(card).backgroundColor
      }
      warning.remove()
      card.remove()
      return result
    }
    const incomingProbe = probeTranscript(incoming)
    const outgoingProbe = probeTranscript(own)
    const out = {
      root: document.documentElement.dataset.theme,
      preference: document.documentElement.dataset.themePreference,
      incoming: { fg: getComputedStyle(incomingText).color, bg: incomingStyle.backgroundColor, ...incomingProbe },
      outgoing: { fg: getComputedStyle(ownText).color, bg: getComputedStyle(own).backgroundColor, ...outgoingProbe },
      incomingToken: incomingStyle.getPropertyValue('--chat-msg-in-bg').trim(),
      outgoingToken: getComputedStyle(own).getPropertyValue('--chat-msg-out-bg').trim()
    }
    incoming.remove()
    return out
  })
  const rgb = (value) => (value.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number)
  const luminance = (value) => {
    const [r, g, b] = rgb(value).map((channel) => {
      const scaled = channel / 255
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (fg, bg) => {
    const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x)
    return (a + 0.05) / (b + 0.05)
  }

  const themes = ['default', 'ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom', 'plain']
  const seen = {}
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    await setAppearance('system')
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system')
    for (const theme of themes) {
      await setRoomTheme(theme)
      await expect(detail).toHaveAttribute('data-chat-theme', theme)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const colors = await readBubbles()
      expect(ratio(colors.incoming.fg, colors.incoming.bg), `${scheme} ${theme} incoming ${JSON.stringify(colors.incoming)}`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(colors.outgoing.fg, colors.outgoing.bg), `${scheme} ${theme} outgoing ${JSON.stringify(colors.outgoing)}`).toBeGreaterThanOrEqual(4.5)
      for (const side of ['incoming', 'outgoing']) {
        const probe = colors[side]
        expect(probe.warningFg, `${scheme} ${theme} ${side} warning color`).toBe(probe.fg)
        expect(probe.transcriptFg, `${scheme} ${theme} ${side} transcript color`).toBe(probe.fg)
        expect(probe.warningBg, `${scheme} ${theme} ${side} warning background`).toBe('rgba(0, 0, 0, 0)')
        expect(probe.transcriptBg, `${scheme} ${theme} ${side} transcript background`).toBe('rgba(0, 0, 0, 0)')
      }
      seen[`${scheme}:${theme}`] = colors
    }
  }
  // The two schemes actually select different message palettes.
  expect(seen['light:ocean'].incoming.bg).not.toBe(seen['dark:ocean'].incoming.bg)
  expect(seen['light:ocean'].outgoing.bg).not.toBe(seen['dark:ocean'].outgoing.bg)

  // Explicit Light/Dark appearance overrides the OS scheme for both the app
  // and the themed chat subtree.
  await setRoomTheme('ocean')
  await expect(detail).toHaveAttribute('data-chat-theme', 'ocean')
  await page.emulateMedia({ colorScheme: 'dark' })
  await setAppearance('light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'light')
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const lightOverride = await readBubbles()
  expect(lightOverride.incoming.bg).toBe(seen['light:ocean'].incoming.bg)
  await page.emulateMedia({ colorScheme: 'light' })
  await setAppearance('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'dark')
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const darkOverride = await readBubbles()
  expect(darkOverride.incoming.bg).toBe(seen['dark:ocean'].incoming.bg)
})

test('auto-read new messages is a per-room setting in room settings @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  const createRoom = async (name) => {
    await page.locator('[data-action="create-room"]').click()
    await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
    await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
    await page.locator('chat-room-create [data-modal-confirm]').click()
    await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('chat-room-header h2')).toHaveText(name)
  }
  await createRoom('Toggle Room')
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await createRoom('Other Room')
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()

  await page.locator('chat-room-list button', { hasText: 'Toggle Room' }).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Toggle Room')
  await expect(page.locator('chat-composer-bar [data-action="read-aloud-toggle"]')).toHaveCount(0)

  const openSettings = async () => {
    await page.locator('[data-action="room-settings"]').click()
    const dialog = page.getByRole('dialog', { name: 'Room settings' })
    await expect(dialog).toBeVisible()
    return dialog
  }
  const switchOf = (locator) => locator.locator('[role="switch"]')
  let dialog = await openSettings()
  let notifications = await openRoomPage(page, 'notifications')
  const toggle = notifications.locator('[data-action="room-read-aloud"]')
  await expect(switchOf(toggle)).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(switchOf(toggle)).toHaveAttribute('aria-checked', 'true')
  await backRoomPage(page)
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toHaveCount(0)

  dialog = await openSettings()
  notifications = await openRoomPage(page, 'notifications')
  await expect(switchOf(notifications.locator('[data-action="room-read-aloud"]'))).toHaveAttribute('aria-checked', 'true')
  await backRoomPage(page)
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toHaveCount(0)

  // A different room starts off.
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await page.locator('chat-room-list button', { hasText: 'Other Room' }).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Other Room')
  dialog = await openSettings()
  notifications = await openRoomPage(page, 'notifications')
  await expect(switchOf(notifications.locator('[data-action="room-read-aloud"]'))).toHaveAttribute('aria-checked', 'false')
})

test('desktop read aloud shows the local Kokoro voice model and can download and delete it @settings', async ({ page }) => {
  const manifest = {
    schema_version: 1,
    tts: {
      default_model: 'kokoro-82m',
      base_url: 'http://127.0.0.1:4174/models/tts/v1/',
      models: [{
        id: 'kokoro-82m',
        version: 1,
        size_bytes: 15,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'tokenizer.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'tokenizer_config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'onnx__model_quantized.onnx', size_bytes: 5, sha256: '0'.repeat(64) },
          { name: 'voices__af_heart.bin', size_bytes: 4, sha256: '0'.repeat(64) }
        ]
      }]
    }
  }
  const bodies = {
    'config.json': '{}',
    'tokenizer.json': '{}',
    'tokenizer_config.json': '{}',
    'onnx__model_quantized.onnx': 'MODEL',
    'voices__af_heart.bin': Buffer.from([0, 0, 0, 0])
  }
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: '3.0.6',
      tts_models_base_url: 'http://127.0.0.1:4174/models/tts/v1/',
      tts_default_model: 'kokoro-82m',
      tts_models: [{
        id: 'kokoro-82m',
        version: 1,
        size_bytes: 15,
        languages: ['en-us'],
        voices: [{ id: 'af_heart', language: 'en-us', gender: 'Female' }]
      }]
    })
  }))
  await page.route('**/models/manifest.json', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(manifest)
  }))
  await page.route('**/models/tts/v1/kokoro-82m/1/*', (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop())
    const body = bodies[name]
    return body === undefined
      ? route.fulfill({ status: 404, body: 'missing' })
      : route.fulfill({ status: 200, contentType: 'application/octet-stream', body })
  })

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=read-aloud')
  const section = page.locator('settings-section-read-aloud')
  await expect(section).toBeVisible({ timeout: 15_000 })
  const row = section.locator('[data-testid="read-aloud-model"]')
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row).toContainText('Kokoro-82M local voice model')
  const download = row.locator('[data-action="download-speech-model"]')
  await expect(download).toHaveText('Download')
  await download.click()
  await expect(row.locator('[data-action="delete-speech-model"]')).toHaveText('Delete')
  await row.locator('[data-action="delete-speech-model"]').click()
  await expect(row.locator('[data-action="download-speech-model"]')).toHaveText('Download')
})

test('desktop transcription settings lists and downloads every available TinyASR model @settings', async ({ page }) => {
  const manifest = {
    schema_version: 1,
    stt: {
      default_model: 'tinyasr-en-es-it-pt',
      base_url: 'http://127.0.0.1:4174/models/stt/v1/',
      models: [
        {
          id: 'tinyasr-en-es-it-pt',
          version: 1,
          size_bytes: 14,
          files: [
            { name: 'en-es-it-pt.tzf', size_bytes: 4, sha256: '0'.repeat(64) },
            { name: 'silero_vad.onnx', size_bytes: 4, sha256: '0'.repeat(64) },
            { name: 'tinylid.bin', size_bytes: 4, sha256: '0'.repeat(64) },
            { name: 'tinypar.tpar', size_bytes: 2, sha256: '0'.repeat(64) }
          ]
        },
        {
          id: 'tinyasr-fr-de',
          version: 1,
          size_bytes: 14,
          files: [
            { name: 'fr-de.tzf', size_bytes: 4, sha256: '0'.repeat(64) },
            { name: 'silero_vad.onnx', size_bytes: 4, sha256: '0'.repeat(64) },
            { name: 'tinylid.bin', size_bytes: 4, sha256: '0'.repeat(64) },
            { name: 'tinypar.tpar', size_bytes: 2, sha256: '0'.repeat(64) }
          ]
        }
      ]
    }
  }
  const bodies = {
    'tinyasr-en-es-it-pt/1/en-es-it-pt.tzf': 'TZF1',
    'tinyasr-en-es-it-pt/1/silero_vad.onnx': 'VAD1',
    'tinyasr-en-es-it-pt/1/tinylid.bin': 'LID1',
    'tinyasr-en-es-it-pt/1/tinypar.tpar': 'PA',
    'tinyasr-fr-de/1/fr-de.tzf': 'TZF2',
    'tinyasr-fr-de/1/silero_vad.onnx': 'VAD2',
    'tinyasr-fr-de/1/tinylid.bin': 'LID2',
    'tinyasr-fr-de/1/tinypar.tpar': 'PA'
  }
  let failEn = true
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: '3.0.6',
      stt_models_base_url: 'http://127.0.0.1:4174/models/stt/v1/',
      stt_default_model: 'tinyasr-en-es-it-pt'
    })
  }))
  await page.route('**/models/manifest.json', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(manifest)
  }))
  await page.route('**/models/stt/v1/**', (route) => {
    const pathname = new URL(route.request().url()).pathname
    const key = decodeURIComponent(pathname.split('/models/stt/v1/')[1] ?? '')
    if (failEn && key.startsWith('tinyasr-en-es-it-pt/')) {
      return route.fulfill({ status: 500, body: 'failed' })
    }
    const body = bodies[key]
    return body === undefined
      ? route.fulfill({ status: 404, body: 'missing' })
      : route.fulfill({ status: 200, contentType: 'application/octet-stream', body })
  })

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=transcription')
  const section = page.locator('settings-section-transcription')
  await expect(section).toBeVisible({ timeout: 15_000 })
  const en = section.locator('[data-stt-model-id="tinyasr-en-es-it-pt"]')
  const fr = section.locator('[data-stt-model-id="tinyasr-fr-de"]')
  await expect(en).toContainText('TinyASR (en, es, it, pt)')
  await expect(en).toContainText('14 B')
  await expect(fr).toContainText('TinyASR (fr, de)')
  await expect(fr).toContainText('14 B')
  for (const row of [en, fr]) {
    await expect(row.locator('[data-action="download-stt-model"]')).toHaveText('Download')
  }

  await en.locator('[data-action="download-stt-model"]').click()
  await expect(en.locator('[role="alert"]')).toHaveText('Download failed. Try again.')
  await expect(en.locator('[data-action="download-stt-model"]')).toBeEnabled()
  failEn = false
  await en.locator('[data-action="download-stt-model"]').click()
  await expect(en.locator('[data-action="delete-stt-model"]')).toHaveText('Delete')

  await fr.locator('[data-action="download-stt-model"]').click()
  await expect(fr.locator('[data-action="delete-stt-model"]')).toHaveText('Delete')
  await en.locator('[data-action="delete-stt-model"]').click()
  await expect(en.locator('[data-action="download-stt-model"]')).toHaveText('Download')
})

test('transcription settings explain when the model manifest cannot be loaded @settings', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version: '3.0.6', stt_default_model: 'tinyasr-en-es-it-pt' })
  }))
  await page.route('**/models/manifest.json', (route) => route.fulfill({ status: 503, body: 'unavailable' }))
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=transcription')
  const section = page.locator('settings-section-transcription')
  await expect(section).toBeVisible({ timeout: 15_000 })
  await expect(section.locator('[data-testid="transcription-models-status"]')).toHaveText('Could not load models. Try again.')
})

test('read aloud controls explain when no speech backend is available @chat @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: undefined })
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('No Speech Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('No Speech Room')

  await expect(page.locator('chat-composer-bar [data-action="read-aloud-toggle"]')).toHaveCount(0)
  await page.locator('[data-action="room-settings"]').click()
  const settingsDialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(settingsDialog).toBeVisible()
  const notificationsPage = await openRoomPage(page, 'notifications')
  const autoRead = notificationsPage.locator('[data-action="room-read-aloud"]')
  await expect(autoRead.locator('[role="switch"]')).toBeDisabled()
  await expect(notificationsPage.locator('.room-settings__hint[role="status"]')).toContainText("Read aloud isn't available")
  await backRoomPage(page)
  await settingsDialog.getByRole('button', { name: 'Done' }).click()

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('no speech')
  await composer.press('Enter')
  const bubble = page.locator('.chat-msg', { hasText: 'no speech' }).last()
  await expect(bubble).toBeVisible()
  await expect(bubble.locator('[data-action="read-aloud"]')).toHaveCount(0)

  await bubble.click({ button: 'right' })
  const menu = page.locator('ui-menu[role="menu"]').last()
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Read aloud' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=read-aloud')
  const section = page.locator('settings-section-read-aloud')
  await expect(section).toBeVisible({ timeout: 15_000 })
  await expect(section.locator('[data-testid="read-aloud-unavailable"]')).toBeVisible()
  await expect(section.locator('select[data-setting-key="speechRate"]')).toBeDisabled()
  await expect(section.locator('ui-search-select .ui-search-select__trigger')).toBeDisabled()
})

test('the room list hides search for small collections and explains when nothing matches @chat @responsive', async ({ page }) => {
  const room = (id) => ({ id: `room-search-${id}`, name: `Search Room ${id}`, current_user_role: 'member' })
  let rooms = [room('1')]
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ rooms })
    })
  })

  await openApp(page, '/app/')
  const list = page.locator('chat-room-list')
  const empty = list.locator('util-empty-state[slot="empty"]')
  const searchBar = list.locator('ui-search-bar')
  await expect(list.locator('li.chat-rooms__item')).toHaveCount(1)
  await expect(empty).toBeHidden()
  await expect(searchBar).toBeHidden()

  rooms = Array.from({ length: 10 }, (_, index) => room(String(index + 1)))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(list.locator('li.chat-rooms__item')).toHaveCount(10)
  const search = searchBar.locator('input')
  await expect(search).toBeVisible()
  await search.fill('zzz')
  await expect(empty).toHaveAttribute('variant', 'no-results')
  await expect(empty).toHaveAttribute('heading', 'No rooms match your search')
  await expect(empty.locator('ui-icon')).toHaveAttribute('name', 'question-circle')
  const clear = empty.locator('[slot="action"]')
  await expect(clear).toBeVisible()
  await expect(clear).toHaveText('Clear search')
  await clear.click()
  await expect(search).toHaveValue('')
  await expect(empty).toBeHidden()
  await expect.poll(() => search.evaluate((el) => document.activeElement === el)).toBe(true)

  // An active query keeps the search visible even when the collection shrinks.
  await search.fill('zzz')
  await expect(empty).toHaveAttribute('variant', 'no-results')
  rooms = [room('1')]
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(list.locator('li.chat-rooms__item')).toHaveCount(0)
  await expect(searchBar).toBeVisible()
  await clear.click()
  await expect(search).toHaveValue('')
  await expect(empty).toBeHidden()
  await expect(list.locator('li.chat-rooms__item')).toHaveCount(1)
  await expect(searchBar).toBeHidden()
})

test('the emoji picker inserts into the composer and reacts to a message @chat @responsive', async ({ page }, testInfo) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Emoji Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Emoji Room')

  // Composer: the picker opens from the toolbar and inserts at the cursor.
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('hello ')
  await page.locator('chat-composer-bar [data-action="emoji"]').click()
  const picker = page.locator('chat-emoji-picker emoji-picker')
  await expect(picker).toBeVisible({ timeout: 15_000 })
  // Phones present the picker as a full-width bottom sheet, regardless of
  // which composer button opened it.
  if (testInfo.project.name === 'mobile') {
    const sheet = page.locator('ui-sheet')
    await expect(sheet).toBeVisible()
    const viewport = page.viewportSize()
    const sheetBox = await sheet.boundingBox()
    expect(Math.abs(sheetBox.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(sheetBox.width - viewport.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(sheetBox.y + sheetBox.height - viewport.height)).toBeLessThanOrEqual(1)
    expect(await sheet.evaluate((el) => ({ left: el.style.left, top: el.style.top }))).toEqual({ left: '', top: '' })
    const pickerBox = await picker.boundingBox()
    expect(Math.abs((pickerBox.x + pickerBox.width / 2) - viewport.width / 2)).toBeLessThanOrEqual(2)
  }
  await picker.evaluate((el) => el.dispatchEvent(new CustomEvent('emoji-click', { detail: { unicode: '😀' } })))
  await expect(composer).toHaveValue('hello 😀')
  await expect(picker).toHaveCount(0)

  await composer.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'hello 😀' })).toBeVisible()

  // Reactions: the per-message picker adds the chosen emoji.
  const message = page.locator('.chat-msg', { hasText: 'hello 😀' })
  await chooseMessageAction(page, message, 'React')
  const reactionPicker = page.locator('chat-emoji-picker emoji-picker')
  await expect(reactionPicker).toBeVisible({ timeout: 15_000 })
  await reactionPicker.evaluate((el) => el.dispatchEvent(new CustomEvent('emoji-click', { detail: { unicode: '🎉' } })))
  await expect(message.locator('[data-reaction-emoji="🎉"]')).toContainText('🎉 1')
  // A second emoji shares the same floating capsule; its heading toggles only that emoji.
  await reactFromQuickMenu(page, message)
  await expect(message.locator('[data-reaction-badge] [data-reaction-emoji]')).toHaveCount(2)
  await message.locator('[data-reaction-badge]').click()
  const details = page.locator('chat-reaction-details')
  await expect(details.locator('.reaction-details__group')).toHaveCount(2)
  const partyGroup = details.locator('.reaction-details__group', { has: page.locator('[data-reaction-emoji="🎉"]').last() })
  await expect(partyGroup.locator('.reaction-details__toggle')).toHaveAttribute('aria-pressed', 'true')
  await partyGroup.locator('.reaction-details__toggle').click()
  await expect(message.locator('[data-reaction-emoji="🎉"]')).toHaveCount(0)
  await expect(message.locator('[data-reaction-emoji="👍"]')).toContainText('👍 1')

  // The details footer reopens the existing picker anchored to the badge.
  await message.locator('[data-reaction-badge]').click()
  const detailsAgain = page.locator('chat-reaction-details')
  await expect(detailsAgain).toBeVisible()
  await detailsAgain.locator('.reaction-details__add').click()
  await expect(detailsAgain).toHaveCount(0)
  const addPicker = page.locator('chat-emoji-picker emoji-picker')
  await expect(addPicker).toBeVisible({ timeout: 15_000 })
  await addPicker.evaluate((el) => el.dispatchEvent(new CustomEvent('emoji-click', { detail: { unicode: '❤️' } })))
  await expect(message.locator('[data-reaction-emoji="❤️"]')).toContainText('❤️ 1')

  // The overhanging badge reserves space so the next message stays clear.
  await composer.fill('Following message')
  await composer.press('Enter')
  const following = page.locator('.chat-msg', { hasText: 'Following message' })
  await expect(following).toBeVisible()
  const [ownBadgeBox, followingBox] = await Promise.all([
    message.locator('[data-reaction-badge]').boundingBox(),
    following.boundingBox()
  ])
  expect(followingBox.y).toBeGreaterThanOrEqual(ownBadgeBox.y + ownBadgeBox.height)
})

test('the smile button always opens quick reactions with recents and the full picker @chat @responsive', async ({ page }, testInfo) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Quick Reactions Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('react to this')
  await composer.press('Enter')
  const message = page.locator('.chat-msg', { hasText: 'react to this' }).last()
  await expect(message).toBeVisible()
  const reactButton = message.locator('[data-action="react-msg"]')
  await expect(reactButton.locator('ui-icon')).toHaveAttribute('name', 'smile-circle')
  await expect(reactButton.locator('ui-icon')).toHaveAttribute('variant', 'bold')
  await expect(reactButton).not.toHaveAttribute('aria-pressed')

  const quickMenu = page.locator('.chat-quick-reactions')
  const openMenu = async () => {
    await reactButton.click()
    await expect(quickMenu).toBeVisible()
  }

  await openMenu()
  // The smile button owns the menu, not the message bubble sheet.
  await expect(page.locator('ui-sheet')).toHaveCount(0)
  const quickButtons = quickMenu.locator('[data-action="quick-reaction"]')
  await expect(quickButtons).toHaveCount(6)
  expect(await quickButtons.allTextContents()).toEqual(['👍', '❤️', '😂', '🎉', '😮', '😢'])
  const moreButton = quickMenu.locator('[data-action="quick-reactions-more"]')
  await expect(moreButton.locator('ui-icon')).toHaveAttribute('name', 'add')
  await expect(moreButton).toHaveAttribute('aria-label', 'React with another emoji')
  const moreStyle = await moreButton.evaluate((el) => {
    const style = getComputedStyle(el)
    return { background: style.backgroundColor, width: style.width, height: style.height }
  })
  expect(moreStyle.background).not.toBe('rgba(0, 0, 0, 0)')
  expect(moreStyle.width).toBe('40px')
  expect(moreStyle.height).toBe('40px')
  const emojiStyle = await quickButtons.first().evaluate((el) => {
    const style = getComputedStyle(el)
    return { background: style.backgroundColor, border: style.borderTopWidth, appearance: style.appearance }
  })
  expect(emojiStyle).toEqual({ background: 'rgba(0, 0, 0, 0)', border: '0px', appearance: 'none' })
  const surfaceStyle = await page.locator('chat-quick-reactions').evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      padding: style.paddingTop,
      radius: style.borderTopLeftRadius,
      border: style.borderTopWidth,
      background: style.backgroundColor,
      shadow: style.boxShadow
    }
  })
  expect(surfaceStyle.padding).toBe('4px')
  expect(surfaceStyle.radius).toBe('9999px')
  expect(surfaceStyle.border).toBe('0px')
  expect(surfaceStyle.background).not.toBe('rgba(0, 0, 0, 0)')
  expect(surfaceStyle.shadow).not.toBe('none')
  const menuStyle = await quickMenu.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      padding: style.paddingTop,
      radius: style.borderTopLeftRadius,
      background: style.backgroundColor,
      shadow: style.boxShadow
    }
  })
  expect(menuStyle).toEqual({
    padding: '0px',
    radius: '0px',
    background: 'rgba(0, 0, 0, 0)',
    shadow: 'none'
  })

  // Picking an emoji toggles the reaction, closes the row, and updates recents.
  await quickButtons.filter({ hasText: '❤️' }).click()
  await expect(quickMenu).toHaveCount(0)
  await expect(message.locator('[data-reaction-emoji="❤️"]')).toContainText('❤️ 1')

  await openMenu()
  const recentButtons = quickMenu.locator('[data-action="quick-reaction"]')
  expect(await recentButtons.allTextContents()).toEqual(['❤️', '👍', '😂', '🎉', '😮', '😢'])
  await expect(recentButtons.first()).toHaveAttribute('aria-pressed', 'true')
  // Tapping an active quick emoji removes it and still keeps it first.
  await recentButtons.first().click()
  await expect(message.locator('[data-reaction-emoji="❤️"]')).toHaveCount(0)

  await openMenu()
  await quickMenu.locator('[data-action="quick-reactions-more"]').click()
  await expect(quickMenu).toHaveCount(0)
  const picker = page.locator('chat-emoji-picker emoji-picker')
  await expect(picker).toBeVisible({ timeout: 15_000 })
  await picker.evaluate((el) => el.dispatchEvent(new CustomEvent('emoji-click', { detail: { unicode: '🎉' } })))
  await expect(message.locator('[data-reaction-emoji="🎉"]')).toContainText('🎉 1')
  await expect(page.locator('chat-emoji-picker')).toHaveCount(0)

  await openMenu()
  expect(await quickMenu.locator('[data-action="quick-reaction"]').allTextContents())
    .toEqual(['🎉', '❤️', '👍', '😂', '😮', '😢'])
  await page.keyboard.press('Escape')
  await expect(quickMenu).toHaveCount(0)

  if (testInfo.project.name === 'mobile') {
    // Long-press still opens the same quick menu.
    await reactButton.evaluate((el) => {
      el.dispatchEvent(new PointerEvent('pointerdown', {
        pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10, bubbles: true, cancelable: true
      }))
    })
    await expect(quickMenu).toBeVisible()
    await reactButton.evaluate((el) => {
      el.dispatchEvent(new PointerEvent('pointerup', {
        pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10, bubbles: true
      }))
    })
    await expect(page.locator('ui-sheet')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(quickMenu).toHaveCount(0)
  }
})

test('a recorded voice message previews and sends with a waveform @attachments', async ({ page }) => {
  await openApp(page, '/app/')
  // The session token makes the attachment upload hit the server.
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'att-voice-1' })
  }))
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Voice Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Voice Room')

  // The empty send button is the mic; a tap starts hands-free recording.
  await page.locator('chat-composer-bar button[type="submit"]').click()
  await expect(page.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(900)
  await page.locator('[data-action="stop-voice"]').click()

  // Preview: audio is available through the custom player and the duration is shown.
  const preview = page.locator('chat-voice-recorder ui-media-player .ui-player')
  await expect(preview).toBeVisible()
  await expect(page.locator('chat-voice-recorder audio')).not.toHaveAttribute('controls', /.*/)
  await expect(page.locator('.voice__preview .voice__timer')).toHaveText(/0:0[01]/)

  await page.locator('[data-action="send-voice"]').click()
  const voice = page.locator('chat-thread-view .chat-msg__voice').last()
  // Encoding and rendering the recorded blob can exceed the default timeout
  // on a loaded machine.
  await expect(voice).toBeVisible({ timeout: 15_000 })
  await expect(voice.locator('.chat-msg__voice-bars span')).not.toHaveCount(0)
  await expect(voice.locator('[data-action="play-voice"]')).toBeVisible()
  await expect(voice.locator('[data-action="play-voice"] ui-icon[name="play"]')).toBeVisible()
  await expect(voice.locator('[data-action="play-voice"] ui-icon[name="play"]')).toHaveAttribute('variant', 'bold')

  // The waveform is a keyboard slider; arrows move the position.
  const bars = voice.locator('.chat-msg__voice-bars')
  await expect(bars).toHaveAttribute('role', 'slider')
  await expect(bars).toHaveAttribute('aria-valuenow', '0')
  await bars.press('ArrowRight')
  await expect(bars).toHaveAttribute('aria-valuenow', '5')
  await bars.press('ArrowLeft')
  await expect(bars).toHaveAttribute('aria-valuenow', '0')
})

test('voice transcription shows progress, transcript actions, and readable retryable errors @attachments @chat', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => { window.__copiedTranscript = text } }
      })
    } catch {}
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'att-voice-transcript-1' })
  }))
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Transcript Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Transcript Room')

  await page.locator('chat-composer-bar button[type="submit"]').click()
  await expect(page.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(900)
  await page.locator('[data-action="stop-voice"]').click()
  await page.locator('[data-action="send-voice"]').click()
  const voice = page.locator('chat-thread-view .chat-msg__voice').last()
  await expect(voice).toBeVisible({ timeout: 15_000 })

  await page.evaluate(() => {
    const view = document.querySelector('chat-thread-view')
    const transcription = view._resolvedClientContext.transcription
    window.__transcriptCalls = []
    window.__transcriptMode = 'progress'
    transcription.transcribe = async (url, options) => {
      window.__transcriptCalls.push({ mode: options.mode })
      if (window.__transcriptMode === 'unavailable') {
        throw new Error('transcription_model_unavailable:tinyasr-en-es-it-pt')
      }
      if (window.__transcriptMode === 'retry') {
        return { text: 'Recovered transcript', mode: options.mode, badQuality: false, transcribedAt: Date.now() }
      }
      window.__transcriptProgress = options.onProgress
      window.__transcriptPartial = options.onPartial
      options.onProgress?.({ stage: 'downloading', loadedBytes: 50, totalBytes: 100 })
      options.onPartial?.('Hello from')
      await new Promise((resolve) => { window.__releaseTranscript = resolve })
      return { text: 'Hello from the voice note', mode: options.mode, badQuality: false, transcribedAt: Date.now() }
    }
  })

  const transcript = page.locator('chat-thread-view .chat-msg__transcript').last()
  const transcribeBtn = voice.locator('[data-action="transcribe-voice"]')
  await expect(transcribeBtn).toBeVisible()
  await expect(transcribeBtn.locator('ui-icon[name="subtitles"]')).toBeVisible()
  await expect(transcribeBtn.locator('ui-icon[name="subtitles"]')).toHaveAttribute('variant', 'bold')
  await expect(transcribeBtn).toHaveAttribute('aria-label', 'Transcribe')
  const spinner = voice.locator('.chat-msg__voice-spinner')
  await transcribeBtn.click()
  await expect(transcribeBtn).toBeHidden()
  await expect(spinner).toBeVisible()
  await expect(spinner.locator('ui-icon[name="loader"]')).toHaveAttribute('animate', 'spin')

  // Progress card: readable status and streamed text, no progress bar or spinner.
  const progress = transcript.locator('.chat-msg__transcript-progress')
  await expect(progress).toBeVisible()
  await expect(progress).toHaveAttribute('role', 'status')
  await expect(progress).toContainText('Downloading model (100 B)')
  await expect(progress.locator('.chat-msg__transcript-stream')).toHaveText('Hello from')
  await expect(progress.locator('[role="progressbar"]')).toHaveCount(0)
  await expect(progress.locator('ui-icon')).toHaveCount(0)

  // A sync/local update re-renders the thread; an in-flight transcription and
  // its progress card must survive the repaint instead of being aborted.
  await page.evaluate(async () => {
    const view = document.querySelector('chat-thread-view')
    const roomId = new URLSearchParams(location.search).get('id')
    await view._resolvedClientContext.chat.addLocal(roomId, 'Thread update')
  })
  await expect(page.locator('chat-thread-view .chat-local-msg', { hasText: 'Thread update' })).toBeVisible()
  await expect(transcript.locator('.chat-msg__transcript-progress')).toBeVisible()
  await expect(voice.locator('.chat-msg__voice-spinner')).toBeVisible()

  // Status updates keep the same card and update its text; partial text streams in.
  await page.evaluate(() => {
    window.__transcriptProgress?.({ stage: 'downloading', loadedBytes: 75, totalBytes: 100 })
  })
  await expect(progress).toContainText('Downloading model (100 B)')

  await page.evaluate(() => { window.__transcriptProgress?.({ stage: 'loading' }) })
  await expect(progress).toContainText('Transcribing…')
  await page.evaluate(() => { window.__transcriptPartial?.('Hello from the voice note') })
  await expect(progress.locator('.chat-msg__transcript-stream')).toHaveText('Hello from the voice note')

  await page.evaluate(() => {
    window.__transcriptProgress?.({ stage: 'transcribing', progress: 0.4 })
  })
  await expect(progress).toContainText('Transcribing…')

  await page.evaluate(() => { window.__releaseTranscript?.() })
  const card = transcript.locator('.chat-msg__transcript-card')
  await expect(card).toBeVisible()
  await expect(spinner).toBeHidden()
  await expect(transcribeBtn).toBeVisible()
  await expect(transcribeBtn).toHaveAttribute('aria-label', 'Transcribe again')
  await expect(card.locator('.chat-msg__transcript-label')).toHaveText('Transcribed')
  await expect(card.locator('.chat-msg__transcript-text')).toHaveText('Hello from the voice note')
  const copy = card.locator('[data-action="copy-transcript"]')
  await expect(copy).toContainText('Copy')
  await copy.click()
  await expect(copy).toContainText('Copied')
  await expect.poll(() => page.evaluate(() => window.__copiedTranscript)).toBe('Hello from the voice note')

  // Replying to the voice note previews its duration and local transcript.
  const voiceBubble = page.locator('.chat-msg').filter({ has: page.locator('.chat-msg__voice') }).last()
  await chooseMessageAction(page, voiceBubble, 'Reply')
  const replyStrip = page.locator('[data-composer-mode="reply"]')
  const replyPreview = page.locator('chat-composer-bar .composer-bar__reply-preview')
  await expect(replyStrip).toContainText(/Replying to You: Voice message · 0:0\d/)
  await expect(replyStrip).toContainText('Hello from the voice note')
  await expect(replyPreview.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'voice')
  await expect(replyPreview.locator('.chat-reply-tile ui-icon')).toHaveAttribute('name', 'microphone')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Voice reply')
  await composer.press('Enter')
  const voiceQuote = page.locator('.chat-msg', { hasText: 'Voice reply' }).last().locator('[data-reply-quote]')
  await expect(voiceQuote).toContainText(/Voice message · 0:0\d/)
  await expect(voiceQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'voice')
  await expect(voiceQuote.locator('.chat-reply-detail')).toHaveText('Hello from the voice note')

  // Failure: readable warning card with icon, message, and Retry action.
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    window.__transcriptMode = 'unavailable'
  })
  await transcribeBtn.click()
  const warning = transcript.locator('.chat-msg__transcript-warning')
  await expect(warning).toBeVisible()
  await expect(warning).toHaveAttribute('role', 'alert')
  await expect(warning.locator('ui-icon[name="danger-triangle"]')).toBeVisible()
  await expect(warning).toContainText("Transcription isn't available on this server yet.")
  await expect.poll(() => transcript.evaluate((root) => {
    const bubble = root.closest('.chat-msg')
    const text = root.querySelector('.chat-msg__transcript-warning-text')
    return getComputedStyle(text).color === getComputedStyle(bubble).color
  })).toBe(true)

  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    window.__transcriptMode = 'retry'
  })
  await warning.locator('[data-action="transcribe-voice-retry"]').click()
  await expect(transcript.locator('.chat-msg__transcript-warning')).toHaveCount(0)
  await expect(transcript.locator('.chat-msg__transcript-text')).toHaveText('Recovered transcript')
})

test('the read-aloud voice picker virtualizes and filters a large list @chat @responsive', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=read-aloud')

  const select = page.locator('settings-section-read-aloud ui-search-select')
  await select.locator('.ui-search-select__trigger').click()
  await expect(select.locator('.ui-search-select__popover')).toBeVisible()

  // The platform can expose thousands of voices; the list is virtualized.
  const options = Array.from({ length: 2000 }, (_, index) => ({ value: `v${index}`, label: `Voice ${index}` }))
  await select.evaluate((el, opts) => el.setAttribute('options', JSON.stringify(opts)), options)
  await expect(select.locator('.ui-search-select__option').first()).toBeVisible()
  expect(await select.locator('.ui-search-select__option').count()).toBeLessThan(50)

  // Search narrows the virtual list to the match.
  await select.locator('.ui-search-select__search').fill('Voice 1999')
  await expect(select.locator('.ui-search-select__option')).toHaveText(['Voice 1999'])

  // Choosing closes the popover and updates the trigger label.
  await select.locator('.ui-search-select__option').click()
  await expect(select.locator('.ui-search-select__popover')).toBeHidden()
  await expect(select.locator('.ui-search-select__value')).toHaveText('Voice 1999')
})

test('the composer autogrows, keeps a per-room draft and toggles the mic @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Draft Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Draft Room')

  const composer = page.locator('chat-composer-bar textarea')
  const send = page.locator('chat-composer-bar button[type="submit"]')
  const sendIcon = send.locator('ui-icon')
  const field = page.locator('chat-composer-bar .composer-bar__field')
  const camera = page.locator('chat-composer-bar [data-action="camera"]')
  await expect(composer).toHaveAttribute('placeholder', 'Message…')
  await expect(send).toHaveAttribute('aria-label', 'Record voice message')
  await expect(sendIcon).toHaveAttribute('name', 'microphone')
  await expect(sendIcon).toHaveAttribute('variant', 'bold')

  // The send/mic control sits outside the composer pill.
  const [fieldBox, sendBox] = [await field.boundingBox(), await send.boundingBox()]
  expect(sendBox.x).toBeGreaterThanOrEqual(fieldBox.x + fieldBox.width - 1)
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).borderRadius)).toBe('24px')

  // On phones the camera button collapses on input focus and returns on blur,
  // freeing horizontal space for the message textarea.
  if (isMobile) {
    await expect(camera).toBeVisible()
    await expect(camera).toHaveAttribute('data-input-focused', 'false')
    const restingWidth = await composer.evaluate((el) => el.getBoundingClientRect().width)
    expect(await camera.evaluate((el) => getComputedStyle(el).transitionProperty)).toContain('transform')
    await composer.focus()
    await expect(camera).toHaveAttribute('data-input-focused', 'true')
    await expect(camera).toHaveAttribute('tabindex', '-1')
    await expect(camera).toHaveAttribute('aria-hidden', 'true')
    await expect.poll(() => camera.evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
    await expect.poll(() => camera.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(0)
    const focusedWidth = await composer.evaluate((el) => el.getBoundingClientRect().width)
    expect(focusedWidth).toBeGreaterThan(restingWidth + 40)
    await composer.blur()
    await expect(camera).toHaveAttribute('data-input-focused', 'false')
    await expect(camera).toHaveAttribute('tabindex', '0')
    await expect(camera).not.toHaveAttribute('aria-hidden', 'true')
    await expect.poll(() => camera.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    await expect.poll(() => camera.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(44)
    const restoredWidth = await composer.evaluate((el) => el.getBoundingClientRect().width)
    expect(Math.abs(restoredWidth - restingWidth)).toBeLessThan(2)
  } else {
    await expect(camera).toBeHidden()
  }

  // The textarea grows with its content instead of scrolling a single line.
  const single = await composer.evaluate((el) => el.getBoundingClientRect().height)
  const many = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`).join('\n')
  await composer.fill(many)
  const tall = await composer.evaluate((el) => el.getBoundingClientRect().height)
  expect(tall).toBeGreaterThan(single + 20)
  await expect(send).toHaveAttribute('aria-label', 'Send message')
  await expect(sendIcon).toHaveAttribute('name', 'plane-2')
  await expect(sendIcon).toHaveAttribute('variant', 'bold')
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).borderRadius)).toBe('12px')
  await expect(field).toHaveCSS('transition-property', 'border-radius')
  await composer.fill('')
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).borderRadius)).toBe('24px')
  await expect(sendIcon).toHaveAttribute('name', 'microphone')
  await expect(sendIcon).toHaveAttribute('variant', 'bold')

  // An attachment alone also turns the mic into send.
  await composer.fill('')
  await expect(send).toHaveAttribute('aria-label', 'Record voice message')
  await page.locator('chat-composer-bar input[type="file"]').setInputFiles({
    name: 'note.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('attachment without text')
  })
  await expect(send).toHaveAttribute('aria-label', 'Send message')
  await page.locator('chat-composer-bar .composer-attachment__remove').first().click()
  await expect(send).toHaveAttribute('aria-label', 'Record voice message')

  if (!isMobile) {
    // Shift+Enter inserts a newline and does not send.
    await composer.fill('line one')
    await composer.press('Shift+Enter')
    await composer.type('line two')
    await expect(composer).toHaveValue(/line one\nline two/)
    await expect(page.locator('chat-thread-view .chat-msg')).toHaveCount(0)
  } else {
    await composer.fill('line one\nline two')
  }

  // Switching rooms flushes the draft; the list shows a draft preview.
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Second Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Second Room')
  await expect(composer).toHaveValue('')

  if (isMobile) await page.locator('[data-action="mobile-back"]').click()
  const draftRow = page.locator('chat-room-list button', { hasText: 'Draft Room' })
  await expect(draftRow).toContainText('Draft: line one')
  await draftRow.click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Draft Room')
  await expect(composer).toHaveValue(/line one\nline two/)

  // Sending consumes the draft and the empty composer shows the mic again.
  if (isMobile) await send.click()
  else await composer.press('Enter')
  await expect(page.locator('chat-thread-view .chat-msg', { hasText: 'line one' })).toBeVisible()
  await expect(composer).toHaveValue('')
  await expect(send).toHaveAttribute('aria-label', 'Record voice message')
  await expect(page.locator('chat-room-list button', { hasText: 'Draft Room' })).not.toContainText('Draft:')
})

test('sending keeps composer focus and rings the whole pill @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Focus Ring Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Focus Ring Room')

  const composer = page.locator('chat-composer-bar textarea')
  const field = page.locator('chat-composer-bar .composer-bar__field')
  const send = page.locator('chat-composer-bar button[type="submit"]')
  const isComposerFocused = () => page.evaluate(() =>
    document.activeElement === document.querySelector('chat-composer-bar textarea')
  )

  // The pill carries the focus ring; the textarea itself has no outline.
  await composer.focus()
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
  await expect(field).toHaveCSS('outline-width', '2px')
  await expect.poll(() => composer.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')
  // Focusing another control inside the pill leaves the pill ring off.
  await page.locator('chat-composer-bar [data-action="emoji"]').focus()
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')

  // Pointer/tap send preserves focus with no blur/refocus cycle.
  await composer.focus()
  await composer.fill('focused send')
  await page.evaluate(() => {
    const input = document.querySelector('chat-composer-bar textarea')
    window.__composerFocusEvents = []
    input.addEventListener('focus', () => window.__composerFocusEvents.push('focus'))
    input.addEventListener('blur', () => window.__composerFocusEvents.push('blur'))
  })
  if (isMobile) await send.tap()
  else await send.click()
  await expect(page.locator('chat-thread-view .chat-msg', { hasText: 'focused send' })).toBeVisible()
  await expect.poll(isComposerFocused).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__composerFocusEvents)).toEqual([])
  await composer.type('still typing')
  await expect(composer).toHaveValue('still typing')

  // Sending from an already-blurred composer leaves focus alone.
  await composer.fill('blurred send')
  await composer.evaluate((el) => el.blur())
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')
  await page.evaluate(() => { window.__composerFocusEvents = [] })
  if (isMobile) await send.tap()
  else await send.click()
  await expect(page.locator('chat-thread-view .chat-msg', { hasText: 'blurred send' })).toBeVisible()
  await expect.poll(isComposerFocused).toBe(false)
  await expect.poll(() => page.evaluate(() => window.__composerFocusEvents)).toEqual([])
})

test('draft updates patch the room list without rebuilding the thread @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Draft Perf Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Draft Perf Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('hello from the thread')
  await composer.press('Enter')
  await expect(page.locator('chat-thread-view .chat-msg')).toHaveCount(1)

  await page.evaluate(() => {
    window.__threadNodeBeforeDraft = document.querySelector('chat-thread-view .chat-msg')
  })
  await composer.fill('still typing a draft')
  const draftRow = page.locator('chat-room-list button', { hasText: 'Draft Perf Room' })
  await expect(draftRow).toContainText('Draft: still typing a draft')
  await page.waitForTimeout(650)
  expect(await page.evaluate(() => document.querySelector('chat-thread-view .chat-msg') === window.__threadNodeBeforeDraft)).toBe(true)
})

test('the mobile camera button attaches a captured photo @chat @responsive', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'camera shortcut is mobile-only')
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Camera Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Camera Room')

  const camera = page.locator('chat-composer-bar [data-action="camera"]')
  await expect(camera).toBeVisible()
  await expect(camera).toHaveAttribute('aria-label', 'Take photo')
  const chooserPromise = page.waitForEvent('filechooser')
  await camera.click()
  const chooser = await chooserPromise
  await chooser.setFiles({
    name: 'camera.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    )
  })
  const attachment = page.locator('chat-composer-bar .composer-attachment').first()
  await expect(attachment).toBeVisible({ timeout: 15_000 })
  await expect(attachment).toHaveAttribute('aria-label', /camera\.png/)
  const thumb = attachment.locator('.composer-attachment__thumb')
  await expect(thumb).toBeVisible()
  await expect(thumb).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => thumb.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
  await expect(page.locator('chat-composer-bar button[type="submit"]')).toHaveAttribute('aria-label', 'Send message')
})

test('composer video attachments show embedded thumbnails and send them as thumbnails @chat @attachments @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  let uploadCount = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: `att-video-${++uploadCount}` })
  }))
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Video Thumb Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles('tests/fixtures/sample-cover.mp4')
  const pending = page.locator('chat-composer-bar .composer-attachment').first()
  await expect(pending).toHaveAttribute('aria-label', /sample-cover\.mp4/)
  await expect(pending).toHaveAttribute('data-status', 'ready', { timeout: 15_000 })
  await expect(pending).toHaveAttribute('data-attachment-kind', 'video')
  const composerThumb = pending.locator('img.composer-attachment__thumb')
  await expect(composerThumb).toBeVisible()
  await expect(composerThumb).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => composerThumb.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)

  await page.locator('chat-composer-bar button[type="submit"]').click()
  const card = page.locator('chat-thread-view [data-attachment-id]').last()
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toHaveAttribute('data-attachment-kind', 'video')
  await expect(card.locator('.chat-msg__attachment-preview')).toBeVisible()
  expect(uploadCount).toBe(2)
})

test('composer image attachments show thumbnails while other files keep icons @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Thumbnail Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Thumbnail Room')

  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    )
  })
  const photoRow = page.locator('chat-composer-bar .composer-attachment').first()
  await expect(photoRow).toBeVisible({ timeout: 15_000 })
  await expect(photoRow).toHaveAttribute('aria-label', /photo\.png/)
  await expect(photoRow).not.toContainText('photo.png')
  await expect(page.locator('chat-composer-bar textarea')).toHaveAttribute('placeholder', 'Add a caption…')
  const thumb = photoRow.locator('.composer-attachment__thumb')
  await expect(thumb).toBeVisible()
  await expect(thumb).toHaveAttribute('src', /^blob:/)
  await expect(thumb).toHaveCSS('object-fit', 'cover')
  await expect(thumb).toHaveCSS('object-position', '50% 50%')
  await expect.poll(() => thumb.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
  expect(await photoRow.evaluate((row) => row.firstElementChild?.tagName)).toBe('IMG')
  await photoRow.locator('.composer-attachment__remove').click()
  await expect(photoRow).toHaveCount(0)

  await fileInput.setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('plain text attachment')
  })
  const noteRow = page.locator('chat-composer-bar .composer-attachment').first()
  await expect(noteRow).toHaveAttribute('aria-label', /notes\.txt/)
  await expect(noteRow).toContainText('TXT')
  await expect(noteRow.locator('.composer-attachment__thumb')).toHaveCount(0)
  await expect(noteRow.locator('ui-icon').first()).toBeAttached()
  expect(await noteRow.evaluate((row) => row.firstElementChild?.tagName)).toBe('UI-ICON')
  await expect(page.locator('chat-composer-bar .composer-attachment__quality')).toHaveCount(1)
})

test('attachment-only messages use compact media tiles and omit generated captions @attachments @chat @critical', async ({ page }) => {
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  let uploadCount = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: `att-mock-${++uploadCount}` })
  }))
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Media Tiles Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Media Tiles Room')

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  )
  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles(['one.png', 'two.png', 'three.png', 'four.png', 'five.png'].map((name) => ({
    name,
    mimeType: 'image/png',
    buffer: png
  })))
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(5)
  await expect(page.locator('chat-composer-bar .composer-attachments__count')).toHaveText('5 attachments')
  await expect(page.locator('chat-composer-bar .composer-attachments__strip')).toHaveCSS('overflow-x', 'auto')
  await expect(page.locator('chat-composer-bar .composer-attachment__quality')).toHaveCount(1)
  await expect(page.locator('chat-composer-bar textarea')).toHaveAttribute('placeholder', 'Add a caption…')
  await expect(page.locator('chat-composer-bar .composer-attachment').first()).toBeVisible()
  const tileBox = await page.locator('chat-composer-bar .composer-attachment').first().boundingBox()
  expect(tileBox.width).toBeLessThanOrEqual(70)
  expect(tileBox.height).toBeLessThanOrEqual(70)
  await page.locator('chat-composer-bar button[type="submit"]').click()

  const message = page.locator('chat-thread-view .chat-msg').last()
  const grid = message.locator('.chat-msg__media-grid[data-count="more"]')
  await expect(grid).toBeVisible({ timeout: 15_000 })
  await expect(grid.locator('.chat-msg__media-tile')).toHaveCount(4)
  const chatThumb = grid.locator('.chat-msg__attachment-preview').first()
  await expect(chatThumb).toBeVisible({ timeout: 15_000 })
  await expect(chatThumb).toHaveCSS('object-fit', 'cover')
  await expect(chatThumb).toHaveCSS('object-position', '50% 50%')
  await expect(grid.locator('.chat-msg__media-more')).toHaveText('+1')
  await expect(message.locator('.chat-msg__body')).toHaveCount(0)
  await expect(message).not.toContainText('Shared ')
  await expect(message.locator('.chat-msg__attachment-dl')).toHaveCount(0)
  await expect(grid.locator('.chat-msg__media-tile').first()).toHaveAttribute('aria-label', /one\.(png|webp|avif)/, { timeout: 15_000 })
  await expect(grid.locator('.chat-msg__media-tile').first()).not.toContainText('.png')
  await expect(page.locator('chat-composer-bar textarea')).toHaveAttribute('placeholder', 'Message…')

  // Three media items use the spec's tall-left + right-stack layout.
  await fileInput.setInputFiles(['a.png', 'b.png', 'c.png'].map((name) => ({
    name,
    mimeType: 'image/png',
    buffer: png
  })))
  await page.locator('chat-composer-bar button[type="submit"]').click()
  const three = page.locator('chat-thread-view .chat-msg').last().locator('.chat-msg__media-grid[data-count="3"]')
  await expect(three).toBeVisible({ timeout: 15_000 })
  const [leftBox, rightBox] = await Promise.all([
    three.locator('.chat-msg__media-tile').nth(0).boundingBox(),
    three.locator('.chat-msg__media-tile').nth(1).boundingBox()
  ])
  expect(leftBox.height).toBeGreaterThan(rightBox.height + 20)

  // Mixed groups render clean media tiles plus compact document rows and keep the caption verbatim.
  await fileInput.setInputFiles([
    { name: 'caption.png', mimeType: 'image/png', buffer: png },
    { name: 'itinerary.txt', mimeType: 'text/plain', buffer: Buffer.from('day one') }
  ])
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(2)
  await page.locator('chat-composer-bar textarea').fill('Trip photos')
  await page.locator('chat-composer-bar button[type="submit"]').click()
  const mixed = page.locator('chat-thread-view .chat-msg').last()
  await expect(mixed.locator('.chat-msg__body')).toHaveText('Trip photos', { timeout: 15_000 })
  await expect(mixed.locator('.chat-msg__media-grid[data-count="1"] .chat-msg__media-tile')).toHaveCount(1)
  const docCard = mixed.locator('.chat-msg__attachment')
  await expect(docCard).toHaveCount(1)
  await expect(docCard).toContainText('itinerary.txt')
  await expect(docCard.locator('[data-action="download-attachment"]')).toBeVisible()
})

test('chat media overlay keeps the room route and chat state stable @chat @attachments @responsive', async ({ page }) => {
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  let uploadCount = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: `att-overlay-${++uploadCount}` })
  }))
  let messageCount = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (route.request().postDataJSON()?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    messageCount += 1
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: `msg-overlay-${messageCount}`, epoch: 1, seq: messageCount })
    })
  })
  await createRoom(page, 'Overlay Route Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Overlay Route Room')
  const roomId = new URL(page.url()).searchParams.get('id')
  expect(roomId).toBeTruthy()

  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  const png = solidPng(640, 480)
  for (const name of ['first.png', 'second.png']) {
    await fileInput.setInputFiles({ name, mimeType: 'image/png', buffer: png })
    await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(1)
    await page.locator('chat-composer-bar button[type="submit"]').click()
    await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(0, { timeout: 15_000 })
  }
  const tiles = page.locator('chat-thread-view .chat-msg__media-tile')
  await expect(tiles).toHaveCount(2, { timeout: 15_000 })
  await expect(page.locator('chat-thread-view .chat-msg [data-send-state="sent"]')).toHaveCount(2, { timeout: 15_000 })
  await expect(tiles.first().locator('img')).toBeVisible({ timeout: 15_000 })
  await expect(tiles.last().locator('img')).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => tiles.first().getAttribute('data-attachment-id')).toMatch(/^att-overlay-/)
  await expect.poll(() => tiles.last().getAttribute('data-attachment-id')).toMatch(/^att-overlay-/)
  const olderId = await tiles.first().getAttribute('data-attachment-id')
  const newestId = await tiles.last().getAttribute('data-attachment-id')
  expect(newestId).toBeTruthy()
  expect(olderId).toBeTruthy()
  expect(newestId).not.toBe(olderId)

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('draft before viewer')
  await expect(composer).toHaveValue('draft before viewer')

  await page.evaluate(() => {
    window.__overlayPhase = 'opening'
    window.__routeIssues = []
    window.__openIssues = []
    const inspect = () => {
      const missing = document.querySelector('[data-testid="chat-detail-missing"]')
      if (missing && getComputedStyle(missing).display !== 'none') {
        window.__routeIssues.push('missing-room')
      }
      const overlay = document.querySelector('[data-testid="surface-overlay"]')
      if (window.__overlayPhase === 'opening' && overlay && !overlay.hidden) {
        const preview = overlay.querySelector('curation-media-viewer img.media-viewer__preview:not([hidden])')
        if (!preview) window.__openIssues.push('overlay-before-preview')
      }
    }
    inspect()
    window.__overlayObserver = new MutationObserver(inspect)
    window.__overlayObserver.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden', 'style', 'class']
    })
  })

  await tiles.last().click()
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')).toBeVisible()
  const openIssues = await page.evaluate(() => {
    window.__overlayPhase = 'open'
    return window.__openIssues
  })
  expect(openIssues).toEqual([])
  const openUrl = new URL(page.url())
  expect(openUrl.searchParams.get('rail')).toBe('core.chat')
  expect(openUrl.searchParams.get('overlay')).toBe('media-viewer')
  expect(openUrl.searchParams.get('id')).toBe(roomId)
  expect(openUrl.searchParams.get('mediaId')).toBe(newestId)
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('1 of 2')
  await expect(page.locator('[data-testid="chat-detail-missing"]')).toBeHidden()
  expect(await page.locator('.chat-detail-view__thread').getAttribute('hidden')).toBeNull()
  await expect(composer).toHaveValue('draft before viewer')

  // Switching media updates only mediaId; the underlying room route and draft stay put.
  const stripThumbs = page.locator('media-viewer-panel .media-viewer__thumb')
  await expect(stripThumbs).toHaveCount(2)
  await stripThumbs.nth(1).click()
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('2 of 2')
  await expect(page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')).toBeVisible()
  const switchedUrl = new URL(page.url())
  expect(switchedUrl.searchParams.get('id')).toBe(roomId)
  expect(switchedUrl.searchParams.get('mediaId')).toBe(olderId)
  await expect(composer).toHaveValue('draft before viewer')

  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(page.locator('media-viewer-panel')).toHaveCount(0)
  await expect(page.locator('[data-testid="chat-detail-missing"]')).toBeHidden()
  await expect(page.locator('.chat-detail-view__thread')).toBeVisible()
  await expect(composer).toHaveValue('draft before viewer')
  const closedUrl = new URL(page.url())
  expect(closedUrl.searchParams.get('overlay')).toBeNull()
  expect(closedUrl.searchParams.get('id')).toBe(roomId)

  const issues = await page.evaluate(() => {
    window.__overlayPhase = 'closed'
    window.__overlayObserver?.disconnect()
    return window.__routeIssues
  })
  expect(issues).toEqual([])
})

test('media viewer opens immediately with a placeholder and reuses cached media on repeat @chat @attachments @responsive', async ({ page }) => {
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  const encryptedById = new Map()
  let uploadCount = 0
  let holdId = null
  let releaseHold
  const hold = new Promise((resolve) => { releaseHold = resolve })
  const filePart = (body, contentType) => {
    const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '')
    if (!match) return null
    const boundary = Buffer.from(`--${match[1] || match[2]}`)
    let cursor = body.indexOf(boundary)
    while (cursor !== -1) {
      const next = body.indexOf(boundary, cursor + boundary.length)
      if (next === -1) break
      const part = body.subarray(cursor + boundary.length, next)
      const headerEnd = part.indexOf('\r\n\r\n')
      if (headerEnd !== -1 && /filename=/.test(part.subarray(0, headerEnd).toString('utf8'))) {
        let data = part.subarray(headerEnd + 4)
        if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) {
          data = data.subarray(0, data.length - 2)
        }
        return Buffer.from(data)
      }
      cursor = next
    }
    return null
  }
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, async (route) => {
    const request = route.request()
    if (request.method() !== 'POST') return route.continue()
    const bytes = filePart(request.postDataBuffer(), request.headers()['content-type'])
    const id = `att-instant-${++uploadCount}`
    if (bytes) encryptedById.set(id, bytes)
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id })
    })
  })
  const attachmentRequests = []
  await page.route(/\/api\/v1\/attachments\/[^/]+$/, async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop())
    attachmentRequests.push(id)
    if (holdId && id === holdId) await hold
    const bytes = encryptedById.get(id)
    if (!bytes) return route.fulfill({ status: 404, body: '' })
    await route.fulfill({
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}`
      },
      body: bytes
    })
  })

  await createRoom(page, 'Instant Viewer Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Instant Viewer Room')
  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles({ name: 'instant.png', mimeType: 'image/png', buffer: solidPng(640, 480) })
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(1)
  await page.locator('chat-composer-bar button[type="submit"]').click()
  const tile = page.locator('chat-thread-view .chat-msg__media-tile').last()
  await expect(tile).toBeVisible({ timeout: 15_000 })

  // Drop decrypted full-size bytes but keep the thumbnail cached, like a cold
  // received photo whose thumbnail came from the message preview.
  const row = await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.chat.clearCache()
    const db = await ctx.storage.openCuration(ctx.auth.session()?.user_id ?? '__anon__')
    const rows = await db.getAll('attachments')
    const item = rows.find((entry) => entry.name === 'instant.png') ?? rows.at(-1)
    await ctx.chat.downloadAttachmentThumbnail(item)
    return { id: item.id, serverAttachmentId: item.serverAttachmentId }
  })
  expect(row.serverAttachmentId).toBeTruthy()
  holdId = row.serverAttachmentId

  await tile.click()
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await expect(viewer).toBeVisible({ timeout: 5_000 })
  const placeholder = page.locator('media-viewer-panel .media-viewer__placeholder')
  const spinner = page.locator('media-viewer-panel .media-viewer__loading')
  const preview = page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')
  await expect(placeholder).toBeVisible()
  await expect(placeholder).toHaveCSS('background-image', /url\(/)
  await expect(spinner).toBeVisible()
  const spinnerAnimation = await spinner.locator('.ui-spinner__ring').evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      name: style.animationName,
      duration: style.animationDuration,
      iterations: style.animationIterationCount,
      animations: el.getAnimations().map((animation) => ({
        name: animation.animationName,
        playState: animation.playState
      }))
    }
  })
  expect(spinnerAnimation.name).toBe('ui-spinner-rotate')
  expect(spinnerAnimation.iterations).toBe('infinite')
  expect(Number.parseFloat(spinnerAnimation.duration)).toBeGreaterThan(0.5)
  expect(spinnerAnimation.animations.some((animation) =>
    animation.name === 'ui-spinner-rotate' && animation.playState === 'running')).toBe(true)
  await expect(preview).toBeHidden()

  // Releasing the encrypted attachment lets the full image replace the blur.
  releaseHold()
  await expect(preview).toBeVisible({ timeout: 15_000 })
  await expect(placeholder).toBeHidden({ timeout: 5_000 })
  await expect(spinner).toBeHidden()
  const activeSlide = page.locator('media-viewer-panel .media-viewer__slide[data-active="true"]')
  await expect(activeSlide).toHaveAttribute('data-thumb', 'true')
  await expect.poll(() => activeSlide.locator('.media-viewer__slide-backdrop').evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/url\(/)
  const firstSrc = await preview.getAttribute('src')
  expect(firstSrc).toMatch(/^blob:/)
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(viewer).toBeHidden()

  // A repeat open uses the cached bytes and stable blob URL without another
  // attachment request or decode/placeholder wait.
  const requestCount = attachmentRequests.length
  await tile.click()
  await expect(viewer).toBeVisible()
  await expect(preview).toBeVisible()
  await expect(placeholder).toBeHidden()
  await expect(spinner).toBeHidden()
  expect(await preview.getAttribute('src')).toBe(firstSrc)
  expect(attachmentRequests.length).toBe(requestCount)
})

test('incoming share opens a room picker and stages text and files in the composer @chat @attachments @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  let uploads = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: `att-share-${++uploads}` })
    })
  })
  await createRoom(page, 'Share Target Room')
  await expect(page.locator('chat-room-header h2')).toHaveText('Share Target Room')
  const fileUrl = 'https://localhost/__shared_test__/shared.txt'
  await page.route('**/__shared_test__/shared.txt', (route) => route.fulfill({
    status: 200,
    contentType: 'text/plain',
    body: 'shared file body'
  }))
  await page.evaluate(({ fileUrl }) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.storeActions.set('incomingShare', {
      id: 'share-test-1',
      title: '',
      text: 'https://example.com/shared-link',
      files: [{ name: 'shared.txt', mimeType: 'text/plain', url: fileUrl, size: 16 }],
      errors: []
    })
    ctx.router.present({ route: 'share-target' })
  }, { fileUrl })

  const picker = page.getByTestId('share-target')
  await expect(picker).toBeVisible({ timeout: 5_000 })
  await expect(picker).toContainText('https://example.com/shared-link')
  await expect(picker).toContainText('shared.txt')
  const search = page.locator('chat-share-target ui-search-bar input')
  await search.fill('no-such-room-zz')
  await expect(picker).toContainText('No matching rooms')
  await search.fill('Share Target Room')
  const roomButton = page.locator('chat-share-target .share-target__room-btn', { hasText: 'Share Target Room' })
  await expect(roomButton).toBeVisible()
  await roomButton.click()

  await expect(page.locator('chat-share-target')).toHaveCount(0)
  await expect(page.locator('chat-room-header h2')).toHaveText('Share Target Room')
  const composer = page.locator('chat-composer-bar textarea')
  await expect(composer).toHaveValue('https://example.com/shared-link')
  const attachment = page.locator('chat-composer-bar .composer-attachment').first()
  await expect(attachment).toBeVisible({ timeout: 15_000 })
  await expect(attachment).toHaveAttribute('data-status', 'ready', { timeout: 15_000 })
  await expect(page.locator('chat-thread-view .chat-msg')).toHaveCount(0)
})

test('outgoing share sends message text and media files through the share API @chat @attachments', async ({ page }) => {
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  let uploads = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: `att-out-${++uploads}` })
    })
  })
  await page.evaluate(() => {
    window.__sharedPayloads = []
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data) => {
        window.__sharedPayloads.push({
          title: data.title || '',
          text: data.text || '',
          url: data.url || '',
          files: (data.files || []).map((file) => ({ name: file.name, type: file.type, size: file.size }))
        })
      }
    })
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: () => true
    })
  })
  await createRoom(page, 'Share Out Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('share this message')
  await composer.press('Enter')
  const bubble = page.locator('chat-thread-view .chat-msg', { hasText: 'share this message' })
  await expect(bubble).toBeVisible({ timeout: 15_000 })
  await chooseMessageAction(page, bubble, 'Share')
  await expect.poll(() => page.evaluate(() => window.__sharedPayloads.length)).toBe(1)
  expect(await page.evaluate(() => window.__sharedPayloads[0].text)).toBe('share this message')

  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles({ name: 'shared-photo.png', mimeType: 'image/png', buffer: solidPng(320, 240) })
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(1)
  await page.locator('chat-composer-bar button[type="submit"]').click()
  const tile = page.locator('chat-thread-view .chat-msg__media-tile').last()
  await expect(tile).toBeVisible({ timeout: 15_000 })
  await tile.click()
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await page.locator('curation-media-viewer [data-action="share-media"]').click()
  await expect.poll(() => page.evaluate(() => window.__sharedPayloads.length)).toBe(2)
  const sharedFile = await page.evaluate(() => window.__sharedPayloads[1].files[0])
  expect(sharedFile.name).toMatch(/shared-photo\.(webp|avif|png|jpeg)$/i)
  expect(sharedFile.type).toMatch(/^image\//)
  expect(sharedFile.size).toBeGreaterThan(0)
})

test('safe-area insets keep the composer and bottom navigation clear of system bars @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  await createRoom(page, 'Safe Area Room')
  const composerBar = page.locator('chat-composer-bar .composer-bar')
  const composerForm = page.locator('chat-composer-bar .composer-bar__form')
  const layout = page.locator('chat-detail-view .chat-detail-view')
  await expect(composerBar).toBeVisible()
  const bottomBefore = await layout.evaluate((element) =>
    Number.parseFloat(element.style.getPropertyValue('--chat-bottom-inset')) || 0
  )

  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-bottom', '48px')
  })
  await expect(composerBar).toHaveCSS('padding-bottom', '48px')
  const viewport = page.viewportSize()
  await expect.poll(async () => {
    const box = await composerForm.boundingBox()
    return box ? Math.round(viewport.height - (box.y + box.height)) : 0
  }).toBeGreaterThanOrEqual(47)
  await expect.poll(() => layout.evaluate((element) =>
    Number.parseFloat(element.style.getPropertyValue('--chat-bottom-inset')) || 0
  )).toBeGreaterThanOrEqual(bottomBefore + 35)

  if (isMobile) {
    await page.locator('[data-action="mobile-back"]').click()
    const rail = page.locator('rail-host .rail-host[data-mode="bottom"]')
    await expect(rail).toHaveCSS('padding-bottom', '48px')
    const railBox = await rail.boundingBox()
    const navItem = await page.locator('rail-host [data-rail-id="core.chat"]').boundingBox()
    expect(navItem.y + navItem.height).toBeLessThanOrEqual(railBox.y + railBox.height - 48 + 1)
  }
})

test('ui-icon glyphs are vertically centered in their hosts and controls @shell @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Icon Centering Room')
  await expect(page.locator('chat-composer-bar')).toBeVisible()
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Icon centering check')
  await composer.press('Enter')
  await expect(page.locator('chat-thread-view .chat-msg', { hasText: 'Icon centering check' })).toBeVisible({ timeout: 15_000 })
  const rows = await page.evaluate(() => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    }
    const metrics = []
    for (const icon of document.querySelectorAll('ui-icon')) {
      if (!isVisible(icon)) continue
      const glyph = icon.querySelector('svg.ui-icon')
      if (!glyph) continue
      const hostRect = icon.getBoundingClientRect()
      const glyphRect = glyph.getBoundingClientRect()
      const control = icon.closest('button, a, [role="button"]')
      const controlRect = control?.getBoundingClientRect()
      metrics.push({
        name: icon.getAttribute('name') || '',
        hostCenter: hostRect.top + hostRect.height / 2,
        glyphCenter: glyphRect.top + glyphRect.height / 2,
        controlCenter: controlRect ? controlRect.top + controlRect.height / 2 : null,
        display: getComputedStyle(icon).display
      })
    }
    return metrics
  })
  expect(rows.length).toBeGreaterThan(5)
  for (const row of rows) {
    expect(['inline-flex', 'flex'], `${row.name} host is flex`).toContain(row.display)
    expect(Math.abs(row.hostCenter - row.glyphCenter), `${row.name} glyph center`).toBeLessThanOrEqual(1)
    if (row.controlCenter !== null) {
      expect(Math.abs(row.hostCenter - row.controlCenter), `${row.name} control center`).toBeLessThanOrEqual(1)
    }
  }
})

test('messages group by sender and become tombstones when deleted @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Grouping Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Grouping Room')

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('first message')
  await composer.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'first message' })).toBeVisible()
  await composer.fill('second message')
  await composer.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'second message' })).toBeVisible()

  // One sticky day separator; both bubbles carry a timestamp; only the run's
  // first bubble repeats the sender name.
  const dates = page.locator('chat-thread-view .chat-thread__date')
  await expect(dates).toHaveCount(1)
  await expect(dates).toHaveText('Today')
  const bubbles = page.locator('chat-thread-view .chat-msg')
  await expect(bubbles).toHaveCount(2)
  // The day label sits above the first bubble in flow instead of being shifted
  // into the bubble by the sticky inset.
  const [dateBox, firstBubbleBox] = await Promise.all([
    dates.boundingBox(),
    bubbles.nth(0).boundingBox()
  ])
  expect(dateBox.y + dateBox.height).toBeLessThanOrEqual(firstBubbleBox.y)
  for (const bubble of await bubbles.all()) {
    await expect(bubble.locator('time.chat-msg__time')).toHaveCount(1)
  }
  await expect(bubbles.nth(0).locator('.chat-msg__meta')).toHaveCount(1)
  await expect(bubbles.nth(1).locator('.chat-msg__meta')).toHaveCount(0)
  await expect(bubbles.nth(0)).toHaveAttribute('data-group-first', 'true')
  await expect(bubbles.nth(1)).toHaveAttribute('data-group-first', 'false')
  // Own messages never show a sender avatar.
  await expect(page.locator('chat-thread-view .chat-msg__avatar')).toHaveCount(0)

  // Unsend keeps the row and renders an in-place tombstone.
  await bubbles.nth(0).click({ button: 'right' })
  const menu = page.locator('ui-menu')
  await expect(menu).toBeVisible()
  await menu.locator('[data-menu-id="unsend"]').click()
  const tombstone = page.locator('chat-thread-view .chat-msg__tombstone')
  await expect(tombstone).toHaveCount(1)
  await expect(tombstone).toHaveText('This message was deleted.')
  await expect(page.locator('chat-thread-view')).not.toContainText('first message')
})

test('the jump-to-latest FAB appears when scrolled up and returns to the end @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Scrolling Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Scrolling Room')

  const composer = page.locator('chat-composer-bar textarea')
  const messages = page.locator('chat-thread-view .chat-thread__messages')
  const fab = page.locator('chat-thread-view [data-action="jump-latest"]')
  const body = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`).join('\n')

  // A short room fits on screen: its first message is marked read at once
  // and the FAB stays hidden.
  await composer.fill(`message 1\n${body}`)
  await composer.press('Enter')
  await expect(page.locator('.chat-msg')).toHaveCount(1)
  await expect(page.locator('chat-thread-view [data-new-messages-divider]')).toHaveCount(0)
  await expect(fab).toBeHidden()
  await expect(fab.locator('ui-icon')).toHaveAttribute('name', 'alt-arrow-down')
  await expect(fab.locator('ui-icon svg path')).not.toHaveCount(0)

  for (let index = 2; index <= 8; index += 1) {
    await composer.fill(`message ${index}\n${body}`)
    await composer.press('Enter')
    await page.waitForTimeout(100)
  }
  await expect(page.locator('.chat-msg')).toHaveCount(8)

  const pane = page.locator('chat-detail-view .chat-detail-view')
  const topChrome = page.locator('chat-detail-view .chat-chrome--top')
  const bottomChrome = page.locator('chat-detail-view .chat-chrome--bottom')

  // The message viewport fills the pane and the chrome floats above it.
  const [paneBox, messagesBox] = [await pane.boundingBox(), await messages.boundingBox()]
  expect(Math.abs(paneBox.x - messagesBox.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(paneBox.y - messagesBox.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(paneBox.width - messagesBox.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(paneBox.height - messagesBox.height)).toBeLessThanOrEqual(1)
  expect(await topChrome.evaluate((element) => getComputedStyle(element).backdropFilter)).not.toBe('none')
  expect(await bottomChrome.evaluate((element) => getComputedStyle(element).backdropFilter)).not.toBe('none')

  // At the end the FAB is hidden; scrolled up it appears.
  await messages.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(fab).toBeHidden()
  await page.waitForTimeout(120)
  await messages.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll'))
  })
  await expect(fab).toBeVisible()
  await expect(fab).toHaveAttribute('aria-label', 'Jump to latest')
  const firstMessageBox = await page.locator('chat-thread-view .chat-msg').first().boundingBox()
  const headerBox = await page.locator('chat-room-header').boundingBox()
  expect(firstMessageBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)

  // Sending while scrolled up pins the thread back to the end, clear of the composer.
  await composer.fill('bounce back')
  await composer.press('Enter')
  await expect.poll(() => messages.evaluate((element) =>
    element.scrollTop + element.clientHeight >= element.scrollHeight - 8
  )).toBe(true)
  await expect(fab).toBeHidden()
  const newestAboveComposer = async () => {
    const [lastMessageBox, composerBox] = await Promise.all([
      page.locator('chat-thread-view .chat-msg').last().boundingBox(),
      page.locator('chat-composer-bar').boundingBox()
    ])
    return lastMessageBox.y + lastMessageBox.height <= composerBox.y + 1
  }
  await expect.poll(newestAboveComposer).toBe(true)

  // A delayed keyboard/composer inset change keeps the newest message visible.
  await page.evaluate(() => {
    const layout = document.querySelector('chat-detail-view .chat-detail-view')
    const top = Math.round(document.querySelector('chat-detail-view .chat-chrome--top').getBoundingClientRect().height)
    const bottom = Math.round(document.querySelector('chat-detail-view .chat-chrome--bottom').getBoundingClientRect().height) + 180
    layout.style.setProperty('--chat-keyboard-inset', '180px')
    layout.style.setProperty('--chat-bottom-inset', `${bottom}px`)
    globalThis.dispatchEvent(new CustomEvent('atoll:chat-insets', { detail: { top, bottom } }))
  })
  await expect.poll(newestAboveComposer).toBe(true)
  await page.evaluate(() => {
    const layout = document.querySelector('chat-detail-view .chat-detail-view')
    const top = Math.round(document.querySelector('chat-detail-view .chat-chrome--top').getBoundingClientRect().height)
    const bottom = Math.round(document.querySelector('chat-detail-view .chat-chrome--bottom').getBoundingClientRect().height)
    layout.style.setProperty('--chat-keyboard-inset', '0px')
    layout.style.setProperty('--chat-bottom-inset', `${bottom}px`)
    globalThis.dispatchEvent(new CustomEvent('atoll:chat-insets', { detail: { top, bottom } }))
  })

  // The FAB itself returns to the end after scrolling up again. Let the
  // post-send delayed pin settle before scrolling away.
  await page.waitForTimeout(300)
  await messages.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll'))
  })
  await expect(fab).toBeVisible()
  await fab.click()
  await expect(fab).toBeHidden()
  await expect.poll(() => messages.evaluate((element) =>
    element.scrollTop + element.clientHeight >= element.scrollHeight - 8
  )).toBe(true)
  await expect.poll(newestAboveComposer).toBe(true)
})

test('send pinning follows local sends and local command results only @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Send Intent Room')
  const composer = page.locator('chat-composer-bar textarea')
  const messages = page.locator('chat-thread-view .chat-thread__messages')
  const fab = page.locator('chat-thread-view [data-action="jump-latest"]')
  const body = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`).join('\n')

  for (let index = 1; index <= 14; index += 1) {
    await composer.fill(`seed ${index}\n${body}`)
    await composer.press('Enter')
    await page.waitForTimeout(50)
  }
  await expect(page.locator('.chat-msg')).toHaveCount(14)
  await page.waitForTimeout(300)
  await messages.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll'))
  })
  await expect(fab).toBeVisible()

  // An own message without local-send intent (another device) must not yank the view.
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const roomId = ctx.router.getRoute()?.id || 'default'
    await ctx.chat.send(roomId, 'from another device')
  })
  await expect(page.locator('.chat-msg', { hasText: 'from another device' })).toHaveCount(1)
  await expect(fab).toBeVisible()
  expect(await messages.evaluate((element) =>
    element.scrollTop + element.clientHeight >= element.scrollHeight - 8
  )).toBe(false)

  // A local slash-command result pins into view above the composer.
  await composer.fill('/roll')
  await composer.press('Enter')
  const localMessage = page.locator('.chat-local-msg').last()
  await expect(localMessage).toBeVisible()
  await expect(fab).toBeHidden()
  await expect.poll(async () => {
    const [localBox, composerBox] = await Promise.all([
      localMessage.boundingBox(),
      page.locator('chat-composer-bar').boundingBox()
    ])
    return localBox.y + localBox.height <= composerBox.y + 1
  }).toBe(true)
})

test('a sent URL gets a link preview card from the proxy @chat', async ({ page }) => {
  const serverPrivate = crypto.getRandomValues(new Uint8Array(32))
  const serverPublic = x25519.getPublicKey(serverPrivate)
  const encoder = new TextEncoder()

  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route('**/api/v1/users/me/devices', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ devices: [] })
  }))
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: '3.0.6',
      extension_proxy_key: toBase64(serverPublic),
      link_preview_proxy_enabled: true
    })
  }))

  // A real 1x1 PNG so the preview image stays mounted (a failed load removes it).
  let imageRequests = 0
  await page.route('https://example.com/og.png', (route) => {
    imageRequests += 1
    return route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64'
      )
    })
  })

  let proxyRequests = 0
  await page.route('**/api/v1/link-preview/proxy', async (route) => {
    proxyRequests += 1
    const body = route.request().postDataJSON()
    const shared = x25519.getSharedSecret(serverPrivate, fromBase64Url(body.ephemeral_pubkey))
    const raw = hkdf(sha256, shared, undefined, encoder.encode('link-preview-content-key-v1'), 32)
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

    const request = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(body.nonce) },
      key,
      fromBase64Url(body.ciphertext)
    )))
    expect(request.url).toBe('https://example.com/article')

    const payload = JSON.stringify({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(
        '<meta property="og:title" content="Proxied title"><meta property="og:description" content="Proxied description"><meta property="og:site_name" content="Example"><meta property="og:image" content="https://example.com/og.png">'
      ).toString('base64'),
      request_id: null
    })
    const nonce = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce }, key, encoder.encode(payload)
    ))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ nonce: toBase64(nonce), ciphertext: toBase64(ciphertext) })
    })
  })

  // The header and composer only exist while a room does.
  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Preview Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Preview Room')

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Check this out https://example.com/article')
  await composer.press('Enter')

  const card = page.locator('chat-thread-view .chat-msg__preview').last()
  // The preview resolves after the proxied fetch; under parallel workers
  // that can take longer than the default assertion timeout.
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toHaveAttribute('href', 'https://example.com/article')
  await expect(card.locator('.chat-msg__preview-title')).toHaveText('Proxied title')
  await expect(card.locator('.chat-msg__preview-desc')).toHaveText('Proxied description')
  await expect(card.locator('.chat-msg__preview-site')).toHaveText('Example')
  expect(await card.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('0px')
  // The card inherits the bubble text colour instead of the global link accent
  // colour, which can match the own-bubble background and hide the metadata.
  const previewColors = await card.evaluate((el) => ({
    card: getComputedStyle(el).color,
    title: getComputedStyle(el.querySelector('.chat-msg__preview-title')).color,
    bubble: getComputedStyle(el.closest('.chat-msg')).color
  }))
  expect(previewColors.card).toBe(previewColors.bubble)
  expect(previewColors.title).toBe(previewColors.bubble)
  // The remote image is gated: nothing is fetched from the linked site until asked.
  await expect(card.locator('img')).toHaveCount(0)
  expect(imageRequests).toBe(0)
  await page.locator('chat-thread-view .chat-msg__preview-image-gate').last().click()
  await expect(card.locator('img')).toHaveAttribute('src', 'https://example.com/og.png')
  await expect(card.locator('img')).toHaveAttribute('loading', 'lazy')
  await expect.poll(() => imageRequests).toBe(1)
  expect(proxyRequests).toBe(1)

  // Replying to the link preview shows its title and the message excerpt.
  const previewBubble = page.locator('.chat-msg').filter({ has: page.locator('.chat-msg__preview') }).last()
  await chooseMessageAction(page, previewBubble, 'Reply')
  const replyStrip = page.locator('[data-composer-mode="reply"]')
  const replyPreview = page.locator('chat-composer-bar .composer-bar__reply-preview')
  await expect(replyStrip).toContainText('Replying to You: Proxied title')
  await expect(replyStrip).toContainText('Check this out https://example.com/article')
  await expect(replyPreview.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'link')
  await expect(replyPreview.locator('.chat-reply-tile ui-icon')).toHaveAttribute('name', 'link')
  await composer.fill('Link reply')
  await composer.press('Enter')
  const linkQuote = page.locator('.chat-msg', { hasText: 'Link reply' }).last().locator('[data-reply-quote]')
  await expect(linkQuote).toContainText('Proxied title')
  expect(await linkQuote.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('0px')
  await expect(linkQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'link')
  await expect(linkQuote.locator('.chat-reply-tile ui-icon')).toHaveAttribute('name', 'link')
  await expect(linkQuote.locator('.chat-reply-detail')).toContainText('Check this out https://example.com/article')
})

test('a disappearing timer badges new messages and shows a dismissible banner @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Disappearing Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Disappearing Room')

  await page.locator('[data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  const retentionPage = await openRoomPage(page, 'retention')
  await retentionPage.locator('select[name="disappearingTimer"]').selectOption('86400')
  await backRoomPage(page)
  await page.getByRole('button', { name: 'Done' }).click()

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('this will expire')
  await composer.press('Enter')

  await expect(page.locator('chat-thread-view .chat-msg--own', { hasText: 'this will expire' })).toBeVisible({ timeout: 15_000 })
  const badge = page.locator('[data-disappearing-badge]').last()
  await expect(badge).toBeVisible({ timeout: 15_000 })
  await expect(badge).toHaveAttribute('aria-label', /^Disappears in/)
  await expect(page.locator('[data-disappearing-banner]')).toBeVisible()

  // Dismissed for the session: it does not come back on the next render.
  await page.locator('.chat-thread__disappearing-close').click()
  await expect(page.locator('[data-disappearing-banner]')).toHaveCount(0)
  await composer.fill('second message')
  await composer.press('Enter')
  await expect(page.locator('[data-disappearing-banner]')).toHaveCount(0)

  // The timer still applies to new messages in the room.
  await expect(page.locator('[data-disappearing-badge]')).toHaveCount(2, { timeout: 15_000 })
})

test('a sticker from the picker sends a sticker message @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Sticker Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Sticker Room')

  await page.locator('chat-composer-bar [data-action="emoji"]').click()
  const picker = page.locator('chat-emoji-picker')
  await expect(picker).toBeVisible()
  await picker.locator('[data-tab="stickers"]').click()

  const cell = picker.locator('.sticker-cell').first()
  await expect(cell).toBeVisible()
  await cell.click()
  await expect(picker).toHaveCount(0)

  const sticker = page.locator('chat-thread-view .chat-msg__sticker').last()
  await expect(sticker).toBeVisible()
  await expect(sticker.locator('img')).toHaveAttribute('alt', /^Sticker: /)
  await expect(sticker.locator('img')).toHaveAttribute('data-entrance', 'pop')
})

test('the message context menu opens on right-click and routes actions @chat @responsive', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    window.__spoken = []
    window.SpeechSynthesisUtterance = class {
      constructor (text) { this.text = text }
    }
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        speak (utterance) {
          window.__spoken.push(utterance.text)
          // Keep the speaking state long enough to observe under load.
          setTimeout(() => utterance.onend?.(), 1000)
        },
        cancel () {},
        getVoices: () => [],
        speaking: false
      }
    })
  })
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Menu Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Menu Room')

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('menu target')
  await composer.press('Enter')
  const bubble = page.locator('.chat-msg', { hasText: 'menu target' }).last()
  await expect(bubble).toBeVisible()

  // Right-click opens the menu at the pointer.
  await bubble.click({ button: 'right' })
  const menu = page.locator('ui-menu[role="menu"]').last()
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('Copy')
  await expect(menu).toContainText('Reply')
  await expect(menu).toContainText('Delete for me')
  await expect(menu.getByRole('menuitem', { name: 'Copy' }).locator('ui-icon')).toHaveAttribute('name', 'copy')
  await expect(menu.getByRole('menuitem', { name: 'Copy' }).locator('ui-icon svg path')).not.toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: 'Reply' }).locator('ui-icon')).toHaveAttribute('name', 'reply')
  await expect(menu.getByRole('menuitem', { name: 'React' }).locator('ui-icon')).toHaveAttribute('name', 'smile-circle')
  await expect(menu.getByRole('menuitem', { name: 'Edit' }).locator('ui-icon')).toHaveAttribute('name', 'pen')
  await expect(menu.getByRole('menuitem', { name: 'Unsend' }).locator('ui-icon')).toHaveAttribute('name', 'trash-bin-minimalistic')
  await expect(menu.getByRole('menuitem', { name: 'Delete for me' }).locator('ui-icon')).toHaveAttribute('name', 'trash-bin-minimalistic')
  await expect(menu.getByRole('menuitem', { name: 'Read aloud' }).locator('ui-icon')).toHaveAttribute('name', 'volume-loud')
  expect(await menu.evaluate((el) =>
    [...el.querySelectorAll('.ui-menu__item')].filter((item) => !item.querySelector('ui-icon')).map((item) => item.textContent)
  )).toEqual([])
  // Phones present the actions as a full-width bottom sheet anchored to the
  // viewport, not to the pressed message/pointer.
  if (testInfo.project.name === 'mobile') {
    const sheet = page.locator('ui-sheet')
    await expect(sheet).toBeVisible()
    const viewport = page.viewportSize()
    const sheetBox = await sheet.boundingBox()
    expect(Math.abs(sheetBox.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(sheetBox.width - viewport.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(sheetBox.y + sheetBox.height - viewport.height)).toBeLessThanOrEqual(1)
    expect(await sheet.evaluate((el) => ({ left: el.style.left, top: el.style.top }))).toEqual({ left: '', top: '' })
    const menuBox = await menu.boundingBox()
    expect(Math.abs((menuBox.x + menuBox.width / 2) - viewport.width / 2)).toBeLessThanOrEqual(2)
    expect(menuBox.width).toBeGreaterThan(sheetBox.width - 40)
    const menuStyle = await menu.locator('.ui-menu').evaluate((el) => {
      const style = getComputedStyle(el)
      return { boxShadow: style.boxShadow, maxWidth: style.maxWidth, background: style.backgroundColor }
    })
    expect(menuStyle).toEqual({ boxShadow: 'none', maxWidth: 'none', background: 'rgba(0, 0, 0, 0)' })
  } else {
    expect(await menu.locator('.ui-menu').evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  }

  // Reply routes into the composer.
  await menu.getByRole('menuitem', { name: 'Reply' }).click()
  await expect(page.locator('[data-composer-mode="reply"]')).toBeVisible()

  // Read aloud rings the bubble while the utterance plays.
  await bubble.click({ button: 'right' })
  const readMenu = page.locator('ui-menu[role="menu"]').last()
  await expect(readMenu).toBeVisible()
  await readMenu.getByRole('menuitem', { name: 'Read aloud' }).click()
  await expect(bubble).toHaveClass(/chat-msg--speaking/)
  await expect(bubble).not.toHaveClass(/chat-msg--speaking/)
  expect(await page.evaluate(() => window.__spoken)).toEqual(['menu target'])

  // Escape closes the menu and a second open still works.
  await bubble.click({ button: 'right' })
  await expect(page.locator('ui-menu[role="menu"]').last()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('ui-menu')).toHaveCount(0)

  // Copying a message confirms with a toast.
  await bubble.click({ button: 'right' })
  await page.locator('ui-menu').last().getByRole('menuitem', { name: 'Copy' }).click()
  const toast = page.locator('chat-thread-view ui-toast')
  await expect(toast).toContainText('Copied')
  await toast.locator('.ui-toast__dismiss').click()
  await expect(toast).toBeHidden()

  // The overflow button opens it too, and Delete for me removes the message.
  await bubble.locator('[data-action="message-menu"]').click()
  await page.locator('ui-menu').last().getByRole('menuitem', { name: 'Delete for me' }).click()
  await expect(page.locator('.chat-msg', { hasText: 'menu target' })).toHaveCount(0)
})

test('a reply quotes its original, jumps to it, and shows a deleted placeholder @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Replies Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('the original')
  await composer.press('Enter')
  const original = page.locator('.chat-msg', { hasText: 'the original' }).first()
  await expect(original).toBeVisible()
  // The reply quote repeats the text, so keep an id locator for the original.
  const originalById = page.locator(`[data-message-id="${await original.getAttribute('data-message-id')}"]`)

  await original.click({ button: 'right' })
  await page.locator('ui-menu').last().getByRole('menuitem', { name: 'Reply' }).click()
  await composer.fill('a reply')
  await composer.press('Enter')

  const quote = page.locator('[data-reply-quote]').last()
  await expect(quote).toContainText('the original')
  await expect(quote).toHaveAttribute('role', 'button')
  await quote.click()
  await expect(originalById).toHaveClass(/chat-msg--highlight/)

  // Unsend keeps the row as a tombstone: the quote explains it.
  await originalById.click({ button: 'right' })
  await page.locator('ui-menu').last().getByRole('menuitem', { name: 'Unsend' }).click()
  await expect(quote).toContainText('Original message deleted')
  await expect(quote.locator('.chat-reply-tile')).toHaveCount(0)
})

test('reply previews show media thumbnails, files, audio, and multi-attachment selection @chat @attachments', async ({ page }) => {
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  let uploadCount = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: `att-reply-${++uploadCount}` })
  }))
  await createRoom(page, 'Reply Media Room')
  const composer = page.locator('chat-composer-bar textarea')
  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  const bubbles = page.locator('chat-thread-view .chat-msg')
  const strip = page.locator('[data-composer-mode="reply"]')
  const stripPreview = page.locator('chat-composer-bar .composer-bar__reply-preview')

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  )
  const wavBuffer = () => {
    const sampleRate = 8000
    const samples = 1600
    const data = Buffer.alloc(samples * 2)
    for (let index = 0; index < samples; index += 1) {
      data.writeInt16LE(Math.round(Math.sin(index / 8) * 12000), index * 2)
    }
    const header = Buffer.alloc(44)
    header.write('RIFF', 0)
    header.writeUInt32LE(36 + data.length, 4)
    header.write('WAVE', 8)
    header.write('fmt ', 12)
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(sampleRate, 24)
    header.writeUInt32LE(sampleRate * 2, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36)
    header.writeUInt32LE(data.length, 40)
    return Buffer.concat([header, data])
  }

  const sendFiles = async (files, caption = '') => {
    const list = Array.isArray(files) ? files : [files]
    const before = await bubbles.count()
    await fileInput.setInputFiles(list)
    await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(list.length, { timeout: 15_000 })
    await expect(page.locator('chat-composer-bar .composer-attachment[data-status="ready"]'))
      .toHaveCount(list.length, { timeout: 15_000 })
    if (caption) await composer.fill(caption)
    await page.locator('chat-composer-bar button[type="submit"]').click()
    await expect(bubbles).toHaveCount(before + 1, { timeout: 15_000 })
    return bubbles.last()
  }
  const startReply = async (message) => {
    await chooseMessageAction(page, message, 'Reply')
    await expect(strip).toBeVisible()
    await expect(stripPreview).toBeVisible()
  }
  const sendReply = async (text) => {
    const before = await bubbles.count()
    await composer.fill(text)
    await composer.press('Enter')
    await expect(strip).toHaveCount(0)
    await expect(stripPreview).toBeHidden()
    await expect(bubbles).toHaveCount(before + 1, { timeout: 15_000 })
    return bubbles.last()
  }

  // Photo with a caption: thumbnail plus the caption.
  const photo = await sendFiles([{ name: 'sunset.png', mimeType: 'image/png', buffer: png }], 'Sunset caption')
  const photoId = await photo.getAttribute('data-message-id')
  await startReply(photo)
  await expect(strip).toContainText('Replying to You: Sunset caption')
  await expect(stripPreview.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'image')
  await expect(stripPreview.locator('.chat-reply-tile img')).toHaveAttribute('src', /^(blob|data):/)
  const photoReply = await sendReply('Photo reply')
  const photoQuote = photoReply.locator('[data-reply-quote]')
  await expect(photoQuote).toContainText('Sunset caption')
  await expect(photoQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'image')
  await expect(photoQuote.locator('.chat-reply-tile__img')).toBeVisible()
  // Clicking the quote thumbnail jumps to the original, never opens the viewer.
  await photoQuote.locator('.chat-reply-tile__img').click()
  await expect(page.locator(`.chat-msg[data-message-id="${photoId}"]`)).toHaveClass(/chat-msg--highlight/)
  await expect(page.locator('media-viewer-panel')).toHaveCount(0)

  // Video without a caption: fallback label, thumbnail, play badge, and duration.
  const video = await sendFiles('tests/fixtures/sample-cover.mp4')
  await startReply(video)
  await expect(strip).toContainText('Replying to You: Video')
  const videoStripTile = stripPreview.locator('.chat-reply-tile')
  await expect(videoStripTile).toHaveAttribute('data-kind', 'video')
  await expect(videoStripTile.locator('.chat-reply-tile__img')).toBeVisible()
  await expect(videoStripTile.locator('.chat-reply-tile__badge')).toContainText('0:01')
  await expect(videoStripTile.locator('.chat-reply-tile__badge ui-icon')).toHaveAttribute('name', 'clapperboard-play')
  const videoReply = await sendReply('Video reply')
  const videoQuote = videoReply.locator('[data-reply-quote]')
  await expect(videoQuote).toContainText('Video')
  await expect(videoQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'video')
  await expect(videoQuote.locator('.chat-reply-tile__img')).toBeVisible()
  await expect(videoQuote.locator('.chat-reply-tile__badge')).toContainText('0:01')

  // Document: file-type icon and filename only, with the full name in the title.
  const doc = await sendFiles([{
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('plain text attachment')
  }])
  await startReply(doc)
  await expect(strip).toContainText('Replying to You: notes.txt')
  await expect(strip.locator('.composer-strip__text')).toHaveAttribute('title', 'notes.txt')
  const docStripTile = stripPreview.locator('.chat-reply-tile')
  await expect(docStripTile).toHaveAttribute('data-kind', 'document')
  await expect(docStripTile.locator('ui-icon')).toHaveAttribute('name', 'document-text')
  const docReply = await sendReply('Doc reply')
  const docQuote = docReply.locator('[data-reply-quote]')
  await expect(docQuote).toContainText('notes.txt')
  await expect(docQuote.locator('.chat-reply-label')).toHaveAttribute('title', 'notes.txt')
  await expect(docQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'document')
  await expect(docQuote.locator('.chat-reply-tile ui-icon')).toHaveAttribute('name', 'document-text')
  await expect(docQuote.locator('.chat-reply-detail')).toHaveCount(0)
  await expect(docQuote).not.toContainText('text/plain')
  await expect(docQuote).not.toContainText(/\d+\s?(B|KB|MB)/)

  // Non-voice audio file: music icon and filename.
  const audio = await sendFiles([{ name: 'memo.wav', mimeType: 'audio/wav', buffer: wavBuffer() }])
  await startReply(audio)
  await expect(strip).toContainText('Replying to You: memo.wav')
  const audioStripTile = stripPreview.locator('.chat-reply-tile')
  await expect(audioStripTile).toHaveAttribute('data-kind', 'audio')
  await expect(audioStripTile.locator('ui-icon')).toHaveAttribute('name', 'music-note')
  const audioReply = await sendReply('Audio reply')
  const audioQuote = audioReply.locator('[data-reply-quote]')
  await expect(audioQuote).toContainText('memo.wav')
  await expect(audioQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'audio')
  await expect(audioQuote.locator('.chat-reply-tile ui-icon')).toHaveAttribute('name', 'music-note')
  await expect(audioQuote.locator('.chat-reply-detail')).toHaveCount(0)

  // Multiple attachments pick the first visual one, never a +N badge.
  const multi = await sendFiles([
    { name: 'agenda.txt', mimeType: 'text/plain', buffer: Buffer.from('agenda') },
    { name: 'cover.png', mimeType: 'image/png', buffer: png }
  ])
  await startReply(multi)
  await expect(strip).toContainText('Replying to You: Photo')
  await expect(stripPreview.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'image')
  await expect(stripPreview).not.toContainText('+1')
  const multiReply = await sendReply('Multi reply')
  const multiQuote = multiReply.locator('[data-reply-quote]')
  await expect(multiQuote).toContainText('Photo')
  await expect(multiQuote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'image')
  await expect(multiQuote).not.toContainText('agenda.txt')
  await expect(multiQuote).not.toContainText('+1')
})

test('sticker replies preview the sticker artwork and label @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Sticker Reply Room')
  await page.locator('chat-composer-bar [data-action="emoji"]').click()
  const picker = page.locator('chat-emoji-picker')
  await expect(picker).toBeVisible()
  await picker.locator('[data-tab="stickers"]').click()
  await picker.locator('.sticker-cell').first().click()
  await expect(picker).toHaveCount(0)

  const stickerBubble = page.locator('.chat-msg').filter({ has: page.locator('.chat-msg__sticker') }).last()
  await expect(stickerBubble).toBeVisible()
  await chooseMessageAction(page, stickerBubble, 'Reply')
  const strip = page.locator('[data-composer-mode="reply"]')
  const stripPreview = page.locator('chat-composer-bar .composer-bar__reply-preview')
  await expect(strip).toContainText('Replying to You: Sticker')
  const stripTile = stripPreview.locator('.chat-reply-tile')
  await expect(stripTile).toHaveAttribute('data-kind', 'sticker')
  await expect(stripTile.locator('img')).toHaveAttribute('src', /\/stickers\//)

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Sticker reply')
  await composer.press('Enter')
  const quote = page.locator('.chat-msg', { hasText: 'Sticker reply' }).last().locator('[data-reply-quote]')
  await expect(quote).toContainText('Sticker')
  await expect(quote.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'sticker')
  await expect(quote.locator('.chat-reply-tile img')).toHaveAttribute('src', /\/stickers\//)
})

test('draft-restored replies restore the preview and cancel clears it @chat', async ({ page }) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Draft Reply Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('draft target')
  await composer.press('Enter')
  const target = page.locator('.chat-msg', { hasText: 'draft target' }).last()
  await chooseMessageAction(page, target, 'Reply')
  const strip = page.locator('[data-composer-mode="reply"]')
  const stripPreview = page.locator('chat-composer-bar .composer-bar__reply-preview')
  await expect(strip).toContainText('Replying to You: draft target')
  await expect(stripPreview.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'text')
  await composer.fill('unfinished reply')

  // Switching rooms saves the reply id with the draft; returning restores both.
  await createRoom(page, 'Other Room')
  await page.locator('chat-room-list button', { hasText: 'Draft Reply Room' }).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Draft Reply Room')
  await expect(composer).toHaveValue('unfinished reply')
  await expect(strip).toContainText('Replying to You: draft target')
  await expect(stripPreview).toBeVisible()
  await expect(stripPreview.locator('.chat-reply-tile')).toHaveAttribute('data-kind', 'text')

  // Cancelling clears the preview tile as well as the strip.
  await page.locator('.composer-strip__cancel').click()
  await expect(strip).toHaveCount(0)
  await expect(stripPreview).toBeHidden()
  await expect(stripPreview.locator('.chat-reply-tile')).toHaveCount(0)
})

test('a horizontal touch swipe replies while a vertical drag scrolls @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Swipe Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('swipe me')
  await composer.press('Enter')
  const bubble = page.locator('.chat-msg', { hasText: 'swipe me' }).last()
  await expect(bubble).toBeVisible()

  const gesture = async (points) => {
    // Dispatch the whole gesture on one node in a single task so a concurrent
    // render replacing the bubble cannot split the pointer sequence.
    await bubble.evaluate((el, trail) => {
      const init = ([clientX, clientY]) => ({ pointerType: 'touch', pointerId: 1, clientX, clientY, bubbles: true })
      el.dispatchEvent(new PointerEvent('pointerdown', init(trail[0])))
      for (const point of trail.slice(1)) el.dispatchEvent(new PointerEvent('pointermove', init(point)))
      el.dispatchEvent(new PointerEvent('pointerup', init(trail.at(-1))))
    }, points)
  }

  // Vertical intent belongs to the message scroller.
  await gesture([[100, 100], [102, 160], [102, 200]])
  await expect(page.locator('[data-composer-mode="reply"]')).toHaveCount(0)

  // A horizontal drag past the threshold starts a reply.
  await gesture([[100, 100], [140, 102], [180, 104]])
  const strip = page.locator('[data-composer-mode="reply"]')
  await expect(strip).toBeVisible()
  await expect(strip).toContainText('swipe me')
  await page.locator('.composer-strip__cancel').click()
  await expect(strip).toHaveCount(0)
})

test('older messages are paginated behind an accessible control @chat @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Pagination Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const composer = page.locator('chat-composer-bar textarea')
  for (let index = 0; index < 51; index += 1) {
    await composer.fill(`message ${index}`)
    await composer.press('Enter')
    // Serialize each send with its render so the window is deterministic.
    await expect(
      page.locator('chat-thread-view .chat-msg', { hasText: `message ${index}` }).first()
    ).toBeVisible({ timeout: 15_000 })
  }

  // More than one page: the oldest message is windowed out and the control appears.
  await expect(page.locator('chat-thread-view .chat-msg').last()).toContainText('message 50', { timeout: 15_000 })
  await expect(page.locator('chat-thread-view .chat-msg', { hasText: 'message 0' })).toHaveCount(0)
  const control = page.locator('chat-thread-view list-page-control button')
  await expect(control).toBeVisible()
  await expect(control).toHaveAttribute('aria-label', 'Load earlier messages')

  // Activating it (sr-only, so focus + Enter) loads the rest and hides itself.
  await control.focus()
  await control.press('Enter')
  await expect(page.locator('chat-thread-view .chat-msg').first()).toContainText('message 0')
  await expect(control).toBeHidden()
})

test('returning to the chat rail reopens the last room @chat @responsive', async ({ page }, testInfo) => {
  // The mobile rail is hidden behind a detail view and its "more" sheet is
  // flaky; the restore logic itself is viewport-independent.
  test.skip(testInfo.project.name === 'mobile', 'mobile rail navigation is flaky')
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.goto('/app/')

  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Remember Me')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Remember Me')

  await clickRail(page, 'core.settings', false)
  await clickRail(page, 'core.chat', false)

  // Back on the rail with nothing selected, the last room is reopened.
  await expect(page.locator('chat-room-header h2')).toHaveText('Remember Me')
})

test('the conversation list shows the last message preview without an unread badge for own messages @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Indicators Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('hello from indicators')
  await composer.press('Enter')
  if (isMobile) await page.locator('[data-action="mobile-back"]').click()

  const row = page.locator('chat-room-list button', { hasText: 'Indicators Room' })
  await expect(row).toContainText('hello from indicators')
  await expect(row.locator('.chat-rooms__badge')).toBeHidden()
})

test('renaming a room in settings updates the encrypted metadata and the thread title @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  // Room metadata is encrypted with keys derived from the identity key.
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Ops')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Ops')

  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  const customize = await openRoomPage(page, 'customize')
  const rename = customize.locator('input[name="roomName"]')
  await expect(rename).toHaveValue('Ops')
  await rename.fill('Ops Renamed')
  await customize.locator('[data-action="rename-room"]').click()

  await expect(page.locator('chat-room-header h2')).toHaveText('Ops Renamed')
  if (!isMobile) {
    await expect(page.locator('chat-room-list button', { hasText: 'Ops Renamed' })).toBeVisible()
  }
})

test('a room avatar uploads as an encrypted attachment and shows in the list @attachments @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))

  // The avatar uploads as an encrypted attachment (the server is mocked here;
  // the live E2E covers the real round-trip and reload).
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'att-avatar-1' })
  }))

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Avatar Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  // A real 256x256 image: the avatar must be at least 128x128.
  const avatarBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    context.fillStyle = '#0d9488'
    context.fillRect(0, 0, 256, 256)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })

  await page.locator('[data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  const customizeAvatar = await openRoomPage(page, 'customize')
  await page.locator('chat-room-settings-modal input[type="file"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(avatarBytes)
  })
  // The crop step previews the square selection at several sizes first.
  const crop = page.locator('chat-room-settings-modal [data-action="apply-avatar-crop"]')
  await expect(crop).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('chat-room-settings-modal .avatar-picker__crop-size[data-size="32"]')).toHaveAttribute('src', /^data:image\/png/)
  await crop.click()
  const preview = page.locator('chat-room-settings-modal .room-settings__avatar-img')
  await expect(preview).toBeVisible({ timeout: 15_000 })
  await expect(preview).toHaveAttribute('src', /^blob:/)
  await expect(customizeAvatar).toBeVisible()
  await backRoomPage(page)
  await page.getByRole('button', { name: 'Done' }).click()

  await expect(page.locator('chat-room-header .chat-room-header__avatar img')).toHaveAttribute('src', /^blob:/, { timeout: 15_000 })
  if (!isMobile) {
    await expect(page.locator('chat-room-list ui-list-item img')).toHaveAttribute('src', /^blob:/, { timeout: 15_000 })
  }
})

test('room creation stages an avatar, cancels the crop on Escape and uploads before opening the room @attachments @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  let uploads = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => {
    uploads += 1
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'att-room-create-avatar' })
    })
  })

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  const dialog = page.locator('chat-room-create')
  await dialog.locator('[data-testid="disclosure-trigger"]').click()
  const picker = dialog.locator('chat-room-avatar-picker')
  // The current user is excluded from default room avatars, so a new room
  // without other members starts on the placeholder until an avatar is picked.
  await expect(picker.locator('img.avatar-picker__preview')).toBeHidden()
  await expect(picker.locator('.avatar-picker__placeholder')).toBeVisible()

  const avatarBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    context.fillStyle = '#0d9488'
    context.fillRect(0, 0, 256, 256)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })
  const file = { name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(avatarBytes) }
  const confirm = dialog.locator('[data-modal-confirm]')

  await picker.locator('input[type="file"]').setInputFiles(file)
  const apply = picker.locator('[data-action="apply-avatar-crop"]')
  await expect(apply).toBeVisible()
  await expect(confirm).toBeDisabled()
  // Escape with a pending crop cancels the crop first and keeps the modal open.
  await page.keyboard.press('Escape')
  await expect(apply).toBeHidden()
  await expect(dialog.locator('ui-modal [role="dialog"]')).toBeVisible()
  await expect(confirm).toBeEnabled()

  await picker.locator('input[type="file"]').setInputFiles(file)
  await apply.click()
  await expect(picker.locator('img.avatar-picker__preview')).toHaveAttribute('src', /^data:image\/png/)
  await expect(confirm).toBeEnabled()
  await confirm.click()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  expect(uploads).toBe(1)
  await expect(page.locator('chat-room-header .chat-room-header__avatar img')).toHaveAttribute('src', /^blob:/, { timeout: 15_000 })
})

test('muting a room shows an indicator in the list and persists in settings @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  // The back button is only visible while mobile shows a detail pane, and the
  // view can change between the check and the click.
  const backIfVisible = async () => {
    const back = page.locator('[data-action="mobile-back"]')
    if (!(await back.isVisible().catch(() => false))) return
    await back.click({ timeout: 2_000 }).catch(() => {})
  }
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Mute Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  const notifications = await openRoomPage(page, 'notifications')
  const toggle = notifications.locator('[data-action="mute-room"]')
  await expect(toggle.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await backRoomPage(page)
  await page.getByRole('button', { name: 'Done' }).click()
  if (isMobile) await backIfVisible()

  const row = page.locator('chat-room-list li', { hasText: 'Mute Room' })
  await expect(row.locator('.chat-rooms__mute')).toBeVisible()

  // The setting round-trips through the encrypted preferences store.
  if (isMobile) await page.locator('chat-room-list button', { hasText: 'Mute Room' }).click()
  const muteReopen = await openRoomPage(page, 'notifications')
  await expect(muteReopen.locator('[data-action="mute-room"] [role="switch"]')).toHaveAttribute('aria-checked', 'true')
  await backRoomPage(page)
  await page.getByRole('button', { name: 'Done' }).click()
  if (isMobile) await backIfVisible()

  // Settings → Notifications lists the muted room and unmutes it from there.
  // Inline rail navigation (instead of clickRail) so a hidden back button
  // cannot stall the test.
  if (isMobile) {
    await backIfVisible()
    await page.locator('[data-action="rail-more"]').click()
  }
  await page.locator('[data-rail-id="core.settings"]').click()
  await page.locator('[data-settings-section="notifications"]').click()
  const mutedRow = page.locator('settings-detail-view [data-unmute-room]', { hasText: 'Mute Room' })
  await expect(mutedRow).toBeVisible()
  // The empty-state hint disappears while a muted room is listed.
  await expect(page.locator('settings-detail-view [data-muted-empty]')).toBeHidden()
  await expect(page.locator('settings-detail-view [data-setting-key="messagePreviews"] [role="switch"]')).toHaveAttribute('aria-checked', 'true')
  // Push state renders from the browser (never opens a permission prompt here).
  await expect(page.locator('settings-detail-view [data-push-status]')).toBeVisible()
  await mutedRow.click()
  await expect(mutedRow).toHaveCount(0)
  await expect(page.locator('settings-detail-view .settings-muted-rooms li')).toHaveCount(0)
})

test('a failed send shows retry and discard actions @chat @responsive @critical', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  // A server-backed room: creating it succeeds, while posting messages gets
  // a permanent 400 rejection.
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'room-failed-send' })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-failed-send\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (route.request().postDataJSON()?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    return route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Attachment rejected' })
    })
  })

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Failed Send Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Failed Send Room')

  // No MLS group can be created against the static server, so the send fails.
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('this will fail')
  await composer.press('Enter')

  await expect(page.locator('[data-send-state="failed"]').last()).toBeVisible()
  await expect(page.locator('[data-send-state="failed"]').last()).toHaveAttribute('role', 'alert')
  await expect(page.locator('[data-send-state="failed"]').last()).toHaveAttribute('aria-live', 'assertive')
  await expect(page.locator('.chat-msg__send-error').last()).toHaveText(/\S/)
  await expect(page.locator('[data-action="retry-send"]').last()).toBeVisible()
  const failedIndicator = page.locator('chat-room-list li', { hasText: 'Failed Send Room' }).locator('.chat-rooms__outbound')
  if (testInfo.project.name === 'desktop') {
    await expect(failedIndicator).toBeVisible()
    await expect(failedIndicator).toHaveAttribute('data-state', 'failed')
    await expect(failedIndicator).toHaveAttribute('name', 'danger-triangle')
    await expect(failedIndicator).toHaveAttribute('label', 'Couldn’t send')
  }
  await expect.poll(async () => {
    const [failedBox, composerBox] = await Promise.all([
      page.locator('.chat-msg--own').last().boundingBox(),
      page.locator('chat-composer-bar').boundingBox()
    ])
    return Boolean(failedBox && composerBox && failedBox.y + failedBox.height <= composerBox.y + 1)
  }).toBe(true)
  if (testInfo.project.name === 'mobile') {
    // Retry/discard plus the action row wrap inside the bubble on a phone.
    const overflow = await page.locator('.chat-thread__messages').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    const [bubbleBox, actionsBox] = await Promise.all([
      page.locator('.chat-msg--own').last().boundingBox(),
      page.locator('.chat-msg--own .chat-msg__actions').last().boundingBox()
    ])
    expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(bubbleBox.x + bubbleBox.width + 1)
  }

  // Retrying still cannot reach the server, so the failed state stays.
  await page.locator('[data-action="retry-send"]').last().click()
  await expect(page.locator('[data-send-state="failed"]').last()).toBeVisible()

  await page.locator('[data-action="discard-send"]').last().click()
  await expect(page.locator('.chat-msg', { hasText: 'this will fail' })).toHaveCount(0)
  if (testInfo.project.name === 'desktop') await expect(failedIndicator).toBeHidden()
})

test('outbound queue shows local state immediately, keeps FIFO order, and posts commands locally @chat @critical', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'room-queue' })
    })
  })
  let releaseUpload
  const uploadGate = new Promise((resolve) => { releaseUpload = resolve })
  let uploadStartedResolve
  const uploadStarted = new Promise((resolve) => { uploadStartedResolve = resolve })
  let uploadCount = 0
  await page.route(/\/api\/v1\/rooms\/room-queue\/attachments$/, async (route) => {
    uploadCount += 1
    if (uploadCount === 1) {
      uploadStartedResolve()
      await uploadGate
    }
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: `att-queue-${uploadCount}` })
    })
  })
  const messagePosts = []
  await page.route(/\/api\/v1\/rooms\/room-queue\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON()
    if (body?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    messagePosts.push(body)
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: `srv-queue-${messagePosts.length}`, epoch: 1, seq: messagePosts.length })
    })
  })

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Queue Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Queue Room')

  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles({ name: 'queued.png', mimeType: 'image/png', buffer: solidPng(32, 24) })
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(1)
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('photo first')
  await page.locator('chat-composer-bar button[type="submit"]').click()

  // The bubble is local before the upload finishes, with the upload indicator.
  const firstBubble = page.locator('.chat-msg--own', { hasText: 'photo first' }).last()
  await expect(firstBubble).toBeVisible({ timeout: 15_000 })
  await expect(firstBubble.locator('.chat-msg__media-tile')).toBeVisible()
  await uploadStarted
  await expect(page.locator('[data-send-state="preparing"]').last()).toBeVisible()
  await expect(page.locator('[data-send-state="preparing"]').last()).toHaveAttribute('role', 'status')
  await expect(page.locator('[data-send-state="preparing"]').last()).toHaveAttribute('aria-live', 'polite')
  await expect(page.locator('[data-send-state="preparing"] ui-icon').last()).toHaveAttribute('name', 'cloud-upload')
  await expect(page.locator('[data-send-state="preparing"] ui-icon').last()).toHaveCSS('animation-name', 'none')
  await expect(firstBubble.locator('.chat-msg__media-tile')).toHaveAttribute('aria-disabled', 'true')
  await expect(firstBubble.locator('.chat-msg__media-tile')).toHaveAttribute('aria-label', 'Preparing…')
  await expect(firstBubble.locator('[data-action="discard-send"]')).toBeVisible()
  const queueRoomIndicator = page.locator('chat-room-list li', { hasText: 'Queue Room' }).locator('.chat-rooms__outbound')
  await expect(queueRoomIndicator).toBeVisible()
  await expect(queueRoomIndicator).toHaveAttribute('data-state', 'preparing')
  await expect(queueRoomIndicator).toHaveAttribute('name', 'cloud-upload')
  await expect(queueRoomIndicator).toHaveAttribute('label', 'Preparing…')
  await expect(composer).toHaveValue('')

  // A following text queues behind the upload instead of overtaking it.
  await composer.fill('after photo')
  await composer.press('Enter')
  await expect(page.locator('.chat-msg--own', { hasText: 'after photo' })).toBeVisible()
  await expect(page.locator('[data-send-state="queued"]').last()).toBeVisible()
  await expect(page.locator('[data-send-state="queued"] ui-icon').last()).toHaveAttribute('name', 'clock-circle')
  await expect(page.locator('.chat-msg--own', { hasText: 'after photo' }).locator('[data-action="discard-send"]')).toBeVisible()

  // Local slash commands render immediately, not behind the media queue.
  await composer.fill('/roll 2')
  await composer.press('Enter')
  await expect(page.locator('.chat-local-msg').last()).toContainText('Rolled 2 dice:')
  expect(messagePosts).toHaveLength(0)

  releaseUpload()
  await expect.poll(() => messagePosts.length, { timeout: 15_000 }).toBe(2)
  await expect(page.locator('[data-send-state="sent"]')).toHaveCount(2, { timeout: 15_000 })
  await expect(page.locator('[data-send-state="sent"] ui-icon').last()).toHaveAttribute('name', 'check-circle')
  await expect(queueRoomIndicator).toBeHidden()
  const ownTexts = (await page.locator('.chat-msg--own .chat-msg__body').allTextContents()).map((text) => text.trim())
  expect(ownTexts).toEqual(['photo first', 'after photo'])
  await expect(page.locator('.chat-local-msg').last()).toContainText('Rolled 2 dice:')
})

test('outbound queue reconnects transient failures and recovers automatically @chat @critical', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'room-reconnect' })
    })
  })
  let attempts = 0
  const attemptBodies = []
  await page.route(/\/api\/v1\/rooms\/room-reconnect\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON()
    if (body?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    attemptBodies.push(body)
    attempts += 1
    if (attempts === 1) {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'temporarily unavailable' })
      })
    }
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: 'srv-reconnect-1', epoch: 1, seq: 1 })
    })
  })

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Reconnect Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('retry me')
  await composer.press('Enter')
  const reconnecting = page.locator('[data-send-state="reconnecting"]').last()
  await expect(reconnecting).toBeVisible({ timeout: 15_000 })
  await expect(reconnecting).toHaveAttribute('aria-label', 'Will retry automatically')
  await expect(reconnecting.locator('ui-icon')).toHaveAttribute('name', 'refresh-circle')
  await expect(reconnecting.locator('ui-icon')).toHaveAttribute('animate', 'spin')
  await expect(reconnecting.locator('ui-icon .ui-icon')).toHaveCSS('animation-name', 'ui-icon-spin')
  await expect(page.locator('.chat-msg--own', { hasText: 'retry me' }).locator('.chat-msg__send-error')).toHaveCount(0)
  const reconnectIndicator = page.locator('chat-room-list li', { hasText: 'Reconnect Room' }).locator('.chat-rooms__outbound')
  await expect(reconnectIndicator).toBeVisible()
  await expect(reconnectIndicator).toHaveAttribute('data-state', 'reconnecting')
  await expect(reconnectIndicator).toHaveAttribute('name', 'refresh-circle')
  await expect(reconnectIndicator).toHaveAttribute('label', 'Will retry automatically')
  await expect(reconnectIndicator).toHaveAttribute('animate', 'spin')
  await expect(reconnectIndicator.locator('.ui-icon')).toHaveCSS('animation-name', 'ui-icon-spin')

  await expect(page.locator('[data-send-state="sent"]').last()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('[data-send-state="sent"]').last().locator('ui-icon')).not.toHaveAttribute('animate', 'spin')
  await expect(reconnectIndicator).toBeHidden()
  await expect(reconnectIndicator).not.toHaveAttribute('animate', 'spin')
  expect(attempts).toBe(2)
  expect(attemptBodies[0].client_message_id).toMatch(/^msg-[0-9a-f-]{36}$/i)
  expect(attemptBodies[1].client_message_id).toBe(attemptBodies[0].client_message_id)
})

test('outbound queues run in parallel across rooms and survive switching rooms mid-send @chat', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  let roomCount = 0
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    roomCount += 1
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: `room-par-${roomCount}` })
    })
  })
  let releaseUpload
  const uploadGate = new Promise((resolve) => { releaseUpload = resolve })
  let uploadStartedResolve
  const uploadStarted = new Promise((resolve) => { uploadStartedResolve = resolve })
  let uploadCount = 0
  await page.route(/\/api\/v1\/rooms\/room-par-1\/attachments$/, async (route) => {
    uploadCount += 1
    if (uploadCount === 1) {
      uploadStartedResolve()
      await uploadGate
    }
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: `att-par-${uploadCount}` })
    })
  })
  const postedRooms = []
  await page.route(/\/api\/v1\/rooms\/room-par-[12]\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (route.request().postDataJSON()?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    const roomId = new URL(route.request().url()).pathname.split('/')[4]
    postedRooms.push(roomId)
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: `srv-${postedRooms.length}`, epoch: 1, seq: postedRooms.length })
    })
  })

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Parallel A')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Parallel A')

  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles({ name: 'slow.png', mimeType: 'image/png', buffer: solidPng(24, 24) })
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(1)
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('slow upload')
  await page.locator('chat-composer-bar button[type="submit"]').click()
  await uploadStarted

  // Create and open room B while room A's upload is still blocked.
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Parallel B')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Parallel B')
  await composer.fill('fast room')
  await composer.press('Enter')
  await expect(page.locator('[data-send-state="sent"]').last()).toBeVisible({ timeout: 15_000 })
  expect(postedRooms).toEqual(['room-par-2'])
  const roomAIndicator = page.locator('chat-room-list li', { hasText: 'Parallel A' }).locator('.chat-rooms__outbound')
  await expect(roomAIndicator).toBeVisible()
  await expect(roomAIndicator).toHaveAttribute('data-state', 'preparing')

  // Room A finishes even though we are viewing room B.
  releaseUpload()
  await expect.poll(() => postedRooms.includes('room-par-1'), { timeout: 15_000 }).toBe(true)
  expect(postedRooms).toEqual(['room-par-2', 'room-par-1'])
  await expect(roomAIndicator).toBeHidden()

  await page.locator('chat-room-list li', { hasText: 'Parallel A' }).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Parallel A')
  await expect(page.locator('[data-send-state="sent"]').last()).toBeVisible({ timeout: 15_000 })
})

test('interrupted upload restores as a non-retryable failed message after reload @chat @critical', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'room-interrupted-upload' })
    })
  })
  let releaseUpload
  const uploadGate = new Promise((resolve) => { releaseUpload = resolve })
  let uploadStartedResolve
  const uploadStarted = new Promise((resolve) => { uploadStartedResolve = resolve })
  await page.route(/\/api\/v1\/rooms\/room-interrupted-upload\/attachments$/, async (route) => {
    uploadStartedResolve()
    await uploadGate
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'att-interrupted-upload' })
    }).catch(() => {})
  })
  const messagePosts = []
  await page.route(/\/api\/v1\/rooms\/room-interrupted-upload\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON()
    if (body?.silent) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    messagePosts.push(body)
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: 'srv-interrupted-recovered', epoch: 1, seq: 1 })
    })
  })

  try {
    await page.goto('/app/')
    await page.locator('[data-action="create-room"]').click()
    await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
    await page.locator('chat-room-create ui-input[data-room-name] input').fill('Interrupted Room')
    await page.locator('chat-room-create [data-modal-confirm]').click()
    await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('chat-room-header h2')).toHaveText('Interrupted Room')

    const fileInput = page.locator('chat-composer-bar input[type="file"]')
    await fileInput.setInputFiles({ name: 'interrupted.png', mimeType: 'image/png', buffer: solidPng(24, 24) })
    await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(1)
    await page.locator('chat-composer-bar textarea').fill('interrupted upload')
    await page.locator('chat-composer-bar button[type="submit"]').click()
    await uploadStarted
    await expect(page.locator('[data-send-state="preparing"]').last()).toBeVisible()
    await page.waitForTimeout(150)

    await page.reload()
    const failedBubble = page.locator('.chat-msg--own', { hasText: 'interrupted upload' }).last()
    await expect(failedBubble).toBeVisible({ timeout: 15_000 })
    await expect(failedBubble.locator('[data-send-state="failed"]')).toBeVisible()
    await expect(failedBubble.locator('.chat-msg__send-error')).toContainText(/re-add .*attachment/i)
    await expect(failedBubble.locator('[data-action="retry-send"]')).toBeHidden()
    await expect(failedBubble.locator('[data-action="retry-without-missing"]')).toBeVisible()
    await expect(failedBubble.locator('[data-action="retry-without-missing"]')).toHaveText('Send without missing attachment')
    await expect(failedBubble.locator('[data-action="discard-send"]')).toBeVisible()

    await failedBubble.locator('[data-action="retry-without-missing"]').click()
    await expect(page.locator('[data-send-state="sent"]').last()).toBeVisible({ timeout: 15_000 })
    expect(messagePosts).toHaveLength(1)
    expect(messagePosts[0].client_message_id).toMatch(/^msg-/)
    const recoveredBubble = page.locator('.chat-msg--own', { hasText: 'interrupted upload' }).last()
    await expect(recoveredBubble.locator('.chat-msg__media-tile')).toHaveCount(0)
  } finally {
    releaseUpload()
  }
})

test('rail navigation switches curation extensions (core.media, core.links) and indexes shared chat links @curation @responsive', async ({ page }, testInfo) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')

  // Share a link in chat first so core.links indexes it automatically
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Design')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const composerInput = page.locator('chat-composer-bar textarea')
  await composerInput.fill('Check out https://atoll.chat/docs for the spec')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'https://atoll.chat/docs' })).toBeVisible({ timeout: 15_000 })

  await clickRail(page, 'core.media', isMobile)
  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.media')
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  await expect(page.locator('media-grid-view')).not.toContainText('{{')
  // All owns the first filter row; the four kind filters share one row that
  // fits the viewport without clipping.
  const filterRows = await page.locator('.media-grid-view__filters').evaluate((el) => {
    const vw = window.innerWidth
    const all = el.querySelector('[data-filter="all"]').getBoundingClientRect()
    const kinds = [...el.querySelectorAll('[data-filter]:not([data-filter="all"])')].map((chip) => chip.getBoundingClientRect())
    return {
      allBottom: all.bottom,
      kindTop: Math.min(...kinds.map((rect) => rect.top)),
      kindBottoms: kinds.map((rect) => rect.bottom),
      fits: el.scrollWidth <= el.clientWidth + 1 && kinds.every((rect) => rect.right <= vw + 0.5),
      oneLine: kinds.every((rect) => Math.abs(rect.top - kinds[0].top) <= 1)
    }
  })
  expect(filterRows.allBottom).toBeLessThanOrEqual(filterRows.kindTop + 1)
  expect(filterRows.oneLine).toBe(true)
  expect(filterRows.fits).toBe(true)
  if (isMobile) {
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 320, height: viewport?.height ?? 844 })
    const narrowRows = await page.locator('.media-grid-view__filters').evaluate((el) => {
      const vw = window.innerWidth
      const all = el.querySelector('[data-filter="all"]').getBoundingClientRect()
      const kinds = [...el.querySelectorAll('[data-filter]:not([data-filter="all"])')].map((chip) => chip.getBoundingClientRect())
      return {
        allBottom: all.bottom,
        kindTop: Math.min(...kinds.map((rect) => rect.top)),
        fits: el.scrollWidth <= el.clientWidth + 1 && kinds.every((rect) => rect.right <= vw + 0.5),
        oneLine: kinds.every((rect) => Math.abs(rect.top - kinds[0].top) <= 1)
      }
    })
    expect(narrowRows.allBottom).toBeLessThanOrEqual(narrowRows.kindTop + 1)
    expect(narrowRows.oneLine).toBe(true)
    expect(narrowRows.fits).toBe(true)
    await page.setViewportSize(viewport)
  }
  const mediaEmpty = page.locator('media-grid-view util-empty-state')
  await expect(mediaEmpty).toBeVisible()
  await expect(mediaEmpty).toHaveAttribute('variant', 'empty')
  await expect(mediaEmpty).toHaveAttribute('heading', 'No media yet')
  await expect(page.locator('media-grid-view .media-grid-view__toolbar')).toBeHidden()
  await expect(page.locator('media-grid-view [data-action="add-media"]')).toHaveCount(0)
  await expect(page.locator('curation-media-grid [data-action="add-media"]')).toHaveCount(0)
  await expect(page.locator('media-grid-view input[type="file"]')).toHaveCount(0)
  await expect(page.locator('media-viewer-panel util-empty-state:visible')).toHaveCount(0)
  if (!isMobile) await expect(page.locator('media-viewer-panel')).toBeVisible()
  expect(page.url()).toContain('rail=core.media')

  await clickRail(page, 'core.links', isMobile)
  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.links')
  await expect(page.locator('links-list-view')).toBeVisible()
  const linkRow = page.locator('[data-link-url="https://atoll.chat/docs"]')
  await expect(linkRow).toBeVisible()
  await expect(page.locator('links-list-view .links-list-view__group')).toHaveText('Today')
  await linkRow.click()
  await expect(page.locator('link-detail-view [data-link-preview="enabled"]')).toBeVisible()

  // Detail metadata comes from the URL, and the source message is reachable.
  const detail = page.locator('link-detail-view')
  await expect(detail.locator('dd').first()).toHaveText('atoll.chat')
  await expect(detail.locator('dd').nth(1)).toHaveText('/docs')
  await expect(detail.locator('[data-action="copy-link"]')).toBeVisible()
  await detail.locator('[data-action="copy-link"]').click()
  const copyToast = detail.locator('ui-toast')
  await expect(copyToast).toContainText('Copied')
  await copyToast.locator('.ui-toast__dismiss').click()
  await expect(copyToast).toBeHidden()
  await expect(detail.locator('[data-action="view-in-chat"]')).toBeVisible()
})

test('missing curation deep links show detail errors with back actions even when collections are empty @curation @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer&id=missing-media')
  const mediaDetail = page.locator('media-viewer-panel')
  const mediaError = mediaDetail.locator('curation-media-viewer util-empty-state')
  await expect(mediaError).toBeVisible()
  await expect(mediaError).toHaveAttribute('variant', 'error')
  await expect(mediaError).toHaveAttribute('heading', 'Media item not found')
  await expect(mediaError.locator('ui-icon')).toHaveAttribute('name', 'danger-triangle')
  const mediaBack = mediaError.locator('button.util-empty__action')
  await expect(mediaBack).toHaveText('Back to media')
  await mediaBack.click()
  await expect(page.locator('media-grid-view util-empty-state')).toBeVisible()
  await expect(page.locator('media-grid-view util-empty-state')).toHaveAttribute('heading', 'No media yet')
  await expect(mediaError).toBeHidden()

  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({
      rail: 'core.links',
      list: 'links',
      detail: 'link',
      id: encodeURIComponent('https://atoll.chat/missing'),
      params: {}
    })
  })
  const linkDetail = page.locator('link-detail-view')
  const linkError = linkDetail.locator('util-empty-state')
  await expect(linkError).toBeVisible()
  await expect(linkError).toHaveAttribute('variant', 'error')
  await expect(linkError).toHaveAttribute('heading', 'Link not found')
  await expect(linkError.locator('ui-icon')).toHaveAttribute('name', 'danger-triangle')
  const linkBack = linkError.locator('button.util-empty__action')
  await expect(linkBack).toHaveText('Back to links')
  await linkBack.click()
  const linksEmpty = page.locator('links-list-view util-empty-state')
  await expect(linksEmpty).toBeVisible()
  await expect(linksEmpty).toHaveAttribute('heading', 'No links yet')
  await expect(page.locator('links-list-view ui-search-bar')).toBeHidden()
  await expect(linkError).toBeHidden()
  if (isMobile) await expect(page.locator('.surface-host__list')).toBeVisible()
})

test('links list owns no-results, detail owns selection, and clearing restores focus @curation @responsive', async ({ page }, testInfo) => {
  test.slow()
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  await createRoom(page, 'Link Rules')
  const composerInput = page.locator('chat-composer-bar textarea')
  await composerInput.fill('Rules at https://atoll.chat/guide')
  await composerInput.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'https://atoll.chat/guide' })).toBeVisible({ timeout: 15_000 })

  await clickRail(page, 'core.links', isMobile)
  await expect(page.locator('links-list-view')).toBeVisible()
  const row = page.locator('[data-link-url="https://atoll.chat/guide"]')
  await expect(row).toBeVisible()
  const detail = page.locator('link-detail-view')
  const detailEmpty = detail.locator('util-empty-state')
  if (!isMobile) {
    await expect(detailEmpty).toBeVisible()
    await expect(detailEmpty).toHaveAttribute('variant', 'selection')
    await expect(detailEmpty).toContainText('No link selected')
    await expect(detailEmpty.locator('button.util-empty__action')).toBeHidden()
  }

  const search = page.locator('links-list-view ui-search-bar input')
  await expect(search).toBeVisible()
  await search.fill('zzz')
  const listEmpty = page.locator('links-list-view util-empty-state')
  await expect(listEmpty).toBeVisible()
  await expect(listEmpty).toHaveAttribute('variant', 'no-results')
  await expect(listEmpty).toHaveAttribute('heading', 'No links match your search')
  await expect(listEmpty.locator('ui-icon')).toHaveAttribute('name', 'question-circle')
  const clear = listEmpty.locator('button.util-empty__action')
  await expect(clear).toHaveText('Clear search')
  await clear.click()
  await expect(search).toHaveValue('')
  await expect(listEmpty).toBeHidden()
  await expect(row).toBeVisible()
  await expect.poll(() => search.evaluate((el) => document.activeElement === el)).toBe(true)

  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({
      rail: 'core.links',
      list: 'links',
      detail: 'link',
      id: encodeURIComponent('https://atoll.chat/missing'),
      params: {}
    })
  })
  await expect(detailEmpty).toBeVisible()
  await expect(detailEmpty).toHaveAttribute('variant', 'error')
  await expect(detailEmpty).toHaveAttribute('heading', 'Link not found')
  const back = detailEmpty.locator('button.util-empty__action')
  await expect(back).toHaveText('Back to links')
  await back.click()
  if (!isMobile) {
    await expect(detailEmpty).toHaveAttribute('variant', 'selection')
    await expect(detailEmpty).toContainText('No link selected')
  } else {
    await expect(page.locator('.surface-host__list')).toBeVisible()
  }
})

test('empty calls history uses the shared 48px empty state @calls @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.calls&list=calls')
  const history = page.locator('calls-history-view')
  await expect(history).toBeVisible()
  const empty = history.locator('util-empty-state')
  await expect(empty).toBeVisible()
  await expect(empty.locator('.util-empty')).toHaveAttribute('data-variant', 'empty')
  await expect(empty).toHaveAttribute('heading', 'No calls yet')
  await expect(empty.locator('ui-icon')).toHaveAttribute('name', 'phone')
  await expect(empty.locator('button.util-empty__action')).toBeHidden()
  const icon = await empty.locator('ui-icon .ui-icon').boundingBox()
  expect(Math.round(icon?.width ?? 0)).toBe(48)
  expect(Math.round(icon?.height ?? 0)).toBe(48)
  const newCall = history.locator('[data-action="start-call"]')
  await expect(newCall).toHaveClass(/c-btn--primary/)
  await expect(newCall).toContainText('New call')
  await expect(newCall.locator('ui-icon')).toHaveAttribute('name', 'phone-calling')
  await expect(newCall.locator('ui-icon')).toHaveAttribute('size', 'sm')
})

test('media grid includes documents under the Documents filter and opens document detail @curation @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await seedMessageAttachments(page, [
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello documents') }
  ])
  const detail = page.locator('media-viewer-panel curation-document-detail')
  const tile = page.locator('media-grid-view button.media-tile[data-kind="document"]')
  await expect(tile).toHaveCount(1)
  await page.locator('curation-media-grid [data-filter="document"]').click()
  await expect(page.locator('media-grid-view button.media-tile')).toHaveCount(1)
  await expect(page.locator('curation-media-grid [data-filter="document"]')).toHaveAttribute('data-active', 'true')
  await tile.click()
  await expect(detail).toBeVisible()
  await expect(detail.locator('[data-doc-title="true"]')).toHaveText('notes.txt')
  await expect(detail.locator('.doc-detail__preview pre')).toContainText('hello documents')
  await detail.locator('[data-action="delete-document"]').click()
  const deleteDialog = page.locator('ui-modal .ui-modal')
  await expect(deleteDialog).toBeVisible()
  await expect(deleteDialog).toContainText('Delete document?')
  await deleteDialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('media-grid-view button.media-tile')).toHaveCount(0)
})

test('media grid hides legacy local-only attachments from curation surfaces @curation', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const userId = ctx.auth.session()?.user_id ?? '__anon__'
    const curation = await ctx.storage.openCuration(userId)
    await curation.put('attachments', 'local-only-row', {
      id: 'local-only-row',
      name: 'broken-local.png',
      mimeType: 'image/png',
      size: 42,
      roomId: 'general',
      messageId: null,
      sender: 'You',
      createdAt: Date.now()
    })
  })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  await expect(page.locator('media-grid-view button.media-tile')).toHaveCount(0)

  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({
      rail: 'core.media',
      list: 'media',
      detail: 'media-viewer',
      id: 'local-only-row',
      params: {}
    })
  })
  const mediaError = page.locator('media-viewer-panel curation-media-viewer util-empty-state')
  await expect(mediaError).toBeVisible()
  await expect(mediaError).toHaveAttribute('heading', 'Media item not found')
})

test('media grid uses clean 3-column tiles and the dark full-screen viewer @curation @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  const viewer = page.locator('media-viewer-panel .media-viewer')
  const tiles = page.locator('media-grid-view button.media-tile')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  )
  // First image opens the dark full-screen viewer with glass top bar, counter,
  // actions, zoom and a live thumbnail strip.
  await seedMessageAttachments(page, [
    { name: 'one.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(1)
  await tiles.first().click()
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')).toBeVisible()
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('1 of 1')
  await expect(page.locator('curation-media-viewer .media-viewer__thumb img')).toBeVisible()
  const viewport = page.viewportSize()
  const viewerBox = await viewer.boundingBox()
  expect(Math.abs(viewerBox.width - viewport.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(viewerBox.height - viewport.height)).toBeLessThanOrEqual(1)
  expect(await viewer.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(17, 17, 17)')
  const topbar = page.locator('curation-media-viewer .media-viewer__topbar')
  await expect(topbar).toBeVisible()
  expect(await topbar.evaluate((el) => getComputedStyle(el).backdropFilter)).toContain('blur')
  await expect(page.locator('curation-media-viewer [data-action="download-media"]')).toBeVisible()
  await expect(page.locator('curation-media-viewer [data-action="open-media-chat"]')).toBeVisible()
  await expect(page.locator('curation-media-viewer [data-action="delete-media"]')).toBeVisible()
  await page.locator('curation-media-viewer [data-action="zoom-in"]').click()
  await expect(page.locator('curation-media-viewer [data-zoom-label="true"]')).toHaveText('1.5×')
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(viewer).toBeHidden()
  await expect(tiles).toHaveCount(1)

  await seedMessageAttachments(page, [
    { name: 'two.png', mimeType: 'image/png', buffer: png },
    { name: 'three.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(3)

  // 3-column flush square grid with sticky date header and hidden metadata.
  await expect(page.locator('media-grid-view .media-grid-view__group').first()).toHaveText('Today')
  const layout = await page.locator('media-grid-view .media-grid-view__grid').evaluate((el) => {
    const style = getComputedStyle(el)
    return { columns: style.gridTemplateColumns.split(' ').length, gap: style.columnGap }
  })
  expect(layout.columns).toBe(3)
  expect(layout.gap).toBe('2px')
  const tilesInfo = await tiles.evaluateAll((els) => els.map((el) => {
    const rect = el.getBoundingClientRect()
    return {
      label: el.getAttribute('aria-label'),
      text: el.innerText.trim(),
      width: rect.width,
      height: rect.height,
      top: rect.top,
      thumb: Boolean(el.querySelector('img.media-tile__thumb:not([hidden])'))
    }
  }))
  expect(tilesInfo).toHaveLength(3)
  for (const tile of tilesInfo) {
    expect(tile.label).toMatch(/^Photo: (one|two|three)\.png, /)
    expect(tile.text).toBe('')
    expect(Math.abs(tile.width - tile.height)).toBeLessThanOrEqual(1)
    expect(tile.thumb).toBe(true)
    expect(Math.abs(tile.top - tilesInfo[0].top)).toBeLessThanOrEqual(1)
  }
  expect(Math.abs(tilesInfo[0].width - tilesInfo[1].width)).toBeLessThanOrEqual(1)

  // The viewer thumbnail strip is a centered horizontal row with a 6px gutter.
  await tiles.nth(1).click()
  await expect(viewer).toBeVisible()
  const stripBar = page.locator('curation-media-viewer .media-viewer__strip')
  const stripList = page.locator('.media-viewer__strip-list')
  const stripThumbs = stripList.locator('button.media-viewer__thumb')
  await expect(stripThumbs).toHaveCount(3)
  const [barBox, listBox] = await Promise.all([stripBar.boundingBox(), stripList.boundingBox()])
  expect(Math.abs(listBox.width - 192)).toBeLessThanOrEqual(1)
  expect(Math.abs((listBox.x - barBox.x) - (barBox.x + barBox.width - (listBox.x + listBox.width)))).toBeLessThanOrEqual(1)
  const stripInfo = await stripList.evaluate((el) => {
    const buttons = [...el.querySelectorAll('button.media-viewer__thumb')]
    const rects = buttons.map((button) => {
      const rect = button.getBoundingClientRect()
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, current: button.getAttribute('aria-current') }
    })
    const style = getComputedStyle(el)
    return {
      display: style.display,
      direction: style.flexDirection,
      overflowX: style.overflowX,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      rects
    }
  })
  expect(stripInfo.display).toBe('flex')
  expect(stripInfo.direction).toBe('row')
  expect(stripInfo.overflowX).toBe('auto')
  for (const [index, rect] of stripInfo.rects.entries()) {
    expect(Math.abs(rect.width - 60)).toBeLessThanOrEqual(1)
    expect(Math.abs(rect.height - 60)).toBeLessThanOrEqual(1)
    expect(Math.abs(rect.top - stripInfo.rects[0].top)).toBeLessThanOrEqual(1)
    if (index > 0) {
      expect(Math.abs((rect.left - stripInfo.rects[index - 1].left - stripInfo.rects[index - 1].width) - 6)).toBeLessThanOrEqual(1)
    }
  }
  expect(stripInfo.rects.filter((rect) => rect.current === 'true')).toHaveLength(1)
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(viewer).toBeHidden()
  if (!isMobile) {
    const selectionPrompt = page.locator('media-viewer-panel curation-media-viewer util-empty-state')
    await expect(selectionPrompt).toBeVisible()
    await expect(selectionPrompt).toHaveAttribute('variant', 'selection')
    await expect(selectionPrompt).toContainText('No media selected')
    await expect(selectionPrompt.locator('button.util-empty__action')).toBeHidden()
  }

  // Filtering a populated collection to zero shows the no-results state and
  // the clear action restores the filter and focus.
  await page.locator('curation-media-grid [data-filter="document"]').click()
  const noResults = page.locator('media-grid-view util-empty-state')
  await expect(noResults).toBeVisible()
  await expect(noResults).toHaveAttribute('variant', 'no-results')
  await expect(noResults).toHaveAttribute('heading', 'No media matches this filter')
  await expect(noResults.locator('ui-icon')).toHaveAttribute('name', 'question-circle')
  const clearFilter = noResults.locator('button.util-empty__action')
  await expect(clearFilter).toHaveText('Show all media')
  await expect(page.locator('.media-grid-view__toolbar')).toBeVisible()
  await clearFilter.click()
  const allFilter = page.locator('curation-media-grid [data-filter="all"]')
  await expect(allFilter).toHaveAttribute('data-active', 'true')
  await expect.poll(() => allFilter.evaluate((el) => document.activeElement === el)).toBe(true)

  // Video attachments show a play badge and open with a video preview.
  await seedMessageAttachments(page, [
    { name: 'sample.mp4', mimeType: 'video/mp4', buffer: await readFile('tests/fixtures/sample.mp4') }
  ])
  await expect(tiles).toHaveCount(4)
  const videoTile = page.locator('media-grid-view button.media-tile[data-kind="video"]').first()
  await expect(videoTile).toHaveAttribute('aria-label', /^Video: sample\.mp4, /)
  await expect(videoTile.locator('.media-tile__badge')).toBeVisible()
  await expect(videoTile).not.toContainText('sample.mp4')
  await videoTile.click()
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('curation-media-viewer video.media-viewer__preview:not([hidden])')).toBeVisible()
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(viewer).toBeHidden()
  if (!isMobile) {
    await page.evaluate(() => document.activeElement?.blur?.())
    await videoTile.hover()
    await expect(videoTile.locator('video.media-tile__preview-video')).toBeVisible({ timeout: 10_000 })
    await page.mouse.move(0, 0)
    await expect(videoTile.locator('video.media-tile__preview-video')).toHaveCount(0)
    await videoTile.focus()
    await expect(videoTile.locator('video.media-tile__preview-video')).toBeVisible({ timeout: 10_000 })
    await videoTile.blur()
    await expect(videoTile.locator('video.media-tile__preview-video')).toHaveCount(0)
  }
})

test('video viewer autoplays, falls back to muted playback with unmute, and shows buffering spinner @curation @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    const originalPlay = HTMLMediaElement.prototype.play
    window.__videoPlayCalls = []
    window.__allowUnmuted = false
    HTMLMediaElement.prototype.play = function () {
      if (this.tagName === 'VIDEO') {
        if (!this.muted && !window.__allowUnmuted) {
          window.__videoPlayCalls.push({ muted: this.muted, blocked: true })
          return Promise.reject(new DOMException('blocked', 'NotAllowedError'))
        }
        window.__videoPlayCalls.push({ muted: this.muted, blocked: false })
      }
      return originalPlay.call(this)
    }
  })
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await seedMessageAttachments(page, [
    { name: 'sample.mp4', mimeType: 'video/mp4', buffer: await readFile('tests/fixtures/sample.mp4') }
  ])
  const tile = page.locator('media-grid-view button.media-tile[data-kind="video"]')
  await tile.click()
  const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
  await expect(video).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)
  const calls = await page.evaluate(() => window.__videoPlayCalls)
  expect(calls.some((call) => call.blocked && !call.muted)).toBe(true)
  expect(calls.some((call) => !call.blocked && call.muted)).toBe(true)
  expect(await video.evaluate((el) => el.muted)).toBe(true)

  const unmute = page.locator('media-viewer-panel .media-viewer__unmute')
  await expect(unmute).toBeVisible()
  await expect(unmute).toContainText('Tap to unmute')
  await expect(unmute.locator('ui-icon')).toHaveAttribute('name', 'volume-loud')
  await page.evaluate(() => { window.__allowUnmuted = true })
  await unmute.click()
  await expect(unmute).toBeHidden()
  await expect.poll(() => video.evaluate((el) => el.muted)).toBe(false)
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)

  const spinner = page.locator('media-viewer-panel .media-viewer__loading')
  await expect(spinner).toBeHidden()
  await page.evaluate(() => {
    document.querySelector('media-viewer-panel video.media-viewer__preview').dispatchEvent(new Event('waiting'))
  })
  await expect(spinner).toBeVisible({ timeout: 1000 })
  await page.evaluate(() => {
    document.querySelector('media-viewer-panel video.media-viewer__preview').dispatchEvent(new Event('playing'))
  })
  await expect(spinner).toBeHidden()
  // A deliberate pause hides the spinner and a waiting event while paused does not show it.
  await video.evaluate((el) => el.pause())
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(true)
  await page.evaluate(() => {
    document.querySelector('media-viewer-panel video.media-viewer__preview').dispatchEvent(new Event('waiting'))
  })
  await page.waitForTimeout(300)
  await expect(spinner).toBeHidden()
})

test('video viewer shows an inline retry state when loading fails and recovers on retry @curation @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await seedMessageAttachments(page, [
    { name: 'sample.mp4', mimeType: 'video/mp4', buffer: await readFile('tests/fixtures/sample.mp4') }
  ])
  let failRequests = true
  const failAttachment = (route) => (
    failRequests ? route.fulfill({ status: 503, body: 'unavailable' }) : route.fallback()
  )
  await page.route(/\/api\/v1\/attachments\/[^/?]+$/, failAttachment)
  const tile = page.locator('media-grid-view button.media-tile[data-kind="video"]')
  await tile.click()
  const error = page.locator('media-viewer-panel .media-viewer__error')
  await expect(error).toBeVisible({ timeout: 15_000 })
  await expect(error).toContainText("Couldn't load this video")
  await expect(page.locator('media-viewer-panel .media-viewer__loading')).toBeHidden()
  await expect(page.locator('curation-media-viewer [data-action="close-viewer"]')).toBeVisible()
  failRequests = false
  await error.locator('.media-viewer__retry').click()
  await expect(error).toBeHidden()
  const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
  await expect(video).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)
})

test('media viewer contains media and drags to pan when zoomed @curation @responsive @critical', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  const viewer = page.locator('media-viewer-panel .media-viewer')
  const counter = page.locator('curation-media-viewer [data-counter="true"]')
  const zoomLabel = page.locator('curation-media-viewer [data-zoom-label="true"]')
  const stage = page.locator('media-viewer-panel .media-viewer__media-slot')
  const tiles = page.locator('media-grid-view button.media-tile')
  const measure = () => page.evaluate(() => {
    const stageEl = document.querySelector('media-viewer-panel .media-viewer__media-slot')
    const img = document.querySelector('curation-media-viewer img.media-viewer__preview:not([hidden])')
    const stageRect = stageEl.getBoundingClientRect()
    const imgRect = img.getBoundingClientRect()
    const style = getComputedStyle(img)
    const matrix = new DOMMatrix(style.transform === 'none' ? undefined : style.transform)
    return {
      stage: {
        width: stageEl.clientWidth,
        height: stageEl.clientHeight,
        left: stageRect.left,
        right: stageRect.right,
        top: stageRect.top,
        bottom: stageRect.bottom,
        centerX: stageRect.left + stageRect.width / 2,
        centerY: stageRect.top + stageRect.height / 2
      },
      image: {
        width: img.offsetWidth,
        height: img.offsetHeight,
        left: imgRect.left,
        right: imgRect.right,
        top: imgRect.top,
        bottom: imgRect.bottom,
        centerX: imgRect.left + imgRect.width / 2,
        centerY: imgRect.top + imgRect.height / 2
      },
      transform: { x: matrix.m41, y: matrix.m42, scale: matrix.m11 },
      objectFit: style.objectFit,
      objectPosition: style.objectPosition
    }
  })
  const drag = async (fromX, fromY, toX, toY) => {
    await page.mouse.move(fromX, fromY)
    await page.mouse.down()
    await page.mouse.move(toX, toY, { steps: 5 })
    await page.mouse.up()
  }
  const zoomBy = async (action, count, start, delta) => {
    for (let step = 1; step <= count; step += 1) {
      await page.locator(`curation-media-viewer [data-action="${action}"]`).click()
      await page.waitForTimeout(120)
      await expect(zoomLabel).toHaveText(`${start + delta * step}×`)
    }
  }
  const png = solidPng(800, 600)
  await seedMessageAttachments(page, [
    { name: 'wide-a.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(1)
  await tiles.first().click()
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await expect(counter).toHaveText('1 of 1')
  const preview = page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')
  await expect(preview).toHaveCSS('object-fit', 'contain')
  await expect(preview).toHaveCSS('object-position', '50% 50%')
  await expect(page.locator('media-grid-view .media-tile__thumb').first()).toHaveCSS('object-fit', 'cover')
  await expect(page.locator('media-grid-view .media-tile__thumb').first()).toHaveCSS('object-position', '50% 50%')
  await expect(page.locator('curation-media-viewer .media-viewer__thumb img').first()).toHaveCSS('object-fit', 'cover')
  await expect(page.locator('curation-media-viewer .media-viewer__thumb img').first()).toHaveCSS('object-position', '50% 50%')

  // Fullscreen media is contained, centered, and never enlarged past native size.
  const fitted = await measure()
  expect(fitted.objectFit).toBe('contain')
  expect(fitted.objectPosition).toBe('50% 50%')
  expect(fitted.image.width).toBeLessThanOrEqual(800)
  expect(fitted.image.height).toBeLessThanOrEqual(600)
  expect(fitted.image.width / fitted.image.height).toBeCloseTo(800 / 600, 2)
  expect(fitted.image.left).toBeGreaterThanOrEqual(fitted.stage.left - 1)
  expect(fitted.image.right).toBeLessThanOrEqual(fitted.stage.right + 1)
  expect(fitted.image.top).toBeGreaterThanOrEqual(fitted.stage.top - 1)
  expect(fitted.image.bottom).toBeLessThanOrEqual(fitted.stage.bottom + 1)
  expect(Math.abs(fitted.image.centerX - fitted.stage.centerX)).toBeLessThanOrEqual(1)
  expect(Math.abs(fitted.image.centerY - fitted.stage.centerY)).toBeLessThanOrEqual(1)
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(viewer).toBeHidden()

  await seedMessageAttachments(page, [
    { name: 'wide-b.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(2)
  await page.locator('media-grid-view button.media-tile[aria-label^="Photo: wide-b.png"]').click()
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await expect(counter).toHaveText('1 of 2')

  await zoomBy('zoom-in', 6, 1, 0.5)
  const zoomed = await measure()
  const maxX = (zoomed.image.width * 4 - zoomed.stage.width) / 2
  const maxY = (zoomed.image.height * 4 - zoomed.stage.height) / 2
  expect(maxX).toBeGreaterThan(20)
  expect(maxY).toBeGreaterThan(20)
  expect(zoomed.transform.scale).toBeCloseTo(4, 2)
  expect(zoomed.transform.x).toBe(0)
  expect(zoomed.transform.y).toBe(0)

  // Dragging while zoomed pans to the edge clamp and never switches media.
  for (let step = 0; step < 3; step += 1) {
    await drag(zoomed.stage.centerX, zoomed.stage.centerY, 2, 2)
  }
  const panned = await measure()
  expect(panned.transform.x).toBeLessThan(-20)
  expect(panned.transform.y).toBeLessThan(-20)
  expect(Math.abs(panned.transform.x + maxX)).toBeLessThanOrEqual(1)
  expect(Math.abs(panned.transform.y + maxY)).toBeLessThanOrEqual(1)
  await expect(counter).toHaveText('1 of 2')

  // Arrow keys pan while zoomed rather than switching media.
  await page.keyboard.press('ArrowLeft')
  const keyboardPanned = await measure()
  expect(keyboardPanned.transform.x).toBeGreaterThan(panned.transform.x + 20)
  await expect(counter).toHaveText('1 of 2')

  await zoomBy('zoom-out', 6, 4, -0.5)
  const reset = await measure()
  expect(reset.transform.scale).toBeCloseTo(1, 2)
  expect(reset.transform.x).toBe(0)
  expect(reset.transform.y).toBe(0)

  // Horizontal swipe still switches media at 1×.
  await drag(reset.stage.centerX + 40, reset.stage.centerY, reset.stage.centerX - 80, reset.stage.centerY)
  await expect(counter).toHaveText('2 of 2')

  // Switching items resets zoom and pan.
  await zoomBy('zoom-in', 2, 1, 0.5)
  const zoomedSecond = await measure()
  await drag(zoomedSecond.stage.centerX, zoomedSecond.stage.centerY, zoomedSecond.stage.centerX - 80, zoomedSecond.stage.centerY)
  await page.locator('curation-media-viewer .media-viewer__thumb').first().click()
  await expect(counter).toHaveText('1 of 2')
  await expect(zoomLabel).toHaveText('1×')
  const switched = await measure()
  expect(switched.transform.scale).toBeCloseTo(1, 2)
  expect(switched.transform.x).toBe(0)
  expect(switched.transform.y).toBe(0)
})

test('media viewer scroll-snap pager supports gestures, focus, zoom and announcements @curation @responsive', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  const viewer = page.locator('media-viewer-panel .media-viewer')
  const stage = page.locator('media-viewer-panel .media-viewer__media-slot')
  const counter = page.locator('curation-media-viewer [data-counter="true"]')
  const zoomLabel = page.locator('curation-media-viewer [data-zoom-label="true"]')
  const live = page.locator('media-viewer-panel .media-viewer__live')
  const tiles = page.locator('media-grid-view button.media-tile')
  const png = solidPng(800, 600)
  await seedMessageAttachments(page, [
    { name: 'one.png', mimeType: 'image/png', buffer: png },
    { name: 'two.png', mimeType: 'image/png', buffer: png },
    { name: 'three.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(3)
  await tiles.nth(1).click()
  await expect(viewer).toBeVisible()
  await expect(counter).toHaveText('2 of 3')
  await expect(page.locator('curation-media-viewer [data-media-title="true"]')).toHaveText('two.png')

  // Initial focus and accessible description are set on open.
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('close-viewer')
  const description = await viewer.evaluate((el) => {
    const id = el.getAttribute('aria-describedby')
    return id ? document.getElementById(id)?.textContent?.trim() : null
  })
  expect(description).toBe('2 of 3')

  // The stage is a scroll-snap pager aligned to the active middle slide.
  const snapInfo = await stage.evaluate((el) => {
    const slide = el.querySelector('.media-viewer__slide')
    const active = el.querySelector('.media-viewer__slide[data-active="true"]')
    const slides = [...el.querySelectorAll('.media-viewer__slide')]
    const style = getComputedStyle(el)
    const slideStyle = slide ? getComputedStyle(slide) : null
    const currentThumb = document.querySelector('curation-media-viewer .media-viewer__thumb[tabindex="0"]')
    return {
      type: style.scrollSnapType,
      align: slideStyle?.scrollSnapAlign,
      stop: slideStyle?.scrollSnapStop,
      touchAction: style.touchAction,
      slides: slides.length,
      activeIndex: active ? slides.indexOf(active) : -1,
      scrollLeft: el.scrollLeft,
      clientWidth: el.clientWidth,
      thumbStops: document.querySelectorAll('curation-media-viewer .media-viewer__thumb[tabindex="0"]').length,
      thumbCurrent: currentThumb?.getAttribute('aria-current')
    }
  })
  expect(snapInfo.type).toBe('x mandatory')
  expect(snapInfo.align).toBe('center')
  expect(snapInfo.stop).toBe('always')
  expect(snapInfo.touchAction).toBe('pan-x')
  expect(snapInfo.slides).toBe(3)
  expect(snapInfo.activeIndex).toBe(1)
  expect(Math.abs(snapInfo.scrollLeft - snapInfo.clientWidth)).toBeLessThanOrEqual(1)
  expect(snapInfo.thumbStops).toBe(1)
  expect(snapInfo.thumbCurrent).toBe('true')

  // Slides use a persistent CSS backdrop instead of a blurred <img>, and loaded
  // neighbours show their sharp preview above the backdrop while swiping.
  const activeSlide = page.locator('media-viewer-panel .media-viewer__slide[data-active="true"]')
  const activeBackdrop = activeSlide.locator('.media-viewer__slide-backdrop')
  await expect(activeSlide).toHaveAttribute('data-thumb', 'true')
  await expect.poll(() => activeBackdrop.evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/url\(/)
  await expect.poll(() => activeBackdrop.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.72')
  await expect(page.locator('media-viewer-panel .media-viewer__slide-thumb')).toHaveCount(0)
  const neighborPreviews = page.locator('media-viewer-panel .media-viewer__slide:not([data-active="true"]) .media-viewer__slide-preview:not([hidden])')
  await expect(neighborPreviews).toHaveCount(2)
  await expect.poll(() => neighborPreviews.evaluateAll((images) => images.every((img) => img.naturalWidth > 0 && String(img.getAttribute('src')).startsWith('blob:')))).toBe(true)
  await expect(page.locator('media-viewer-panel .media-viewer__slide[data-active="true"] .media-viewer__slide-preview:not([hidden])')).toHaveCount(0)

  // Tab is trapped within the viewer, wraps through the current roving thumbnail,
  // and the scrollable stage adds no tab stop.
  await expect(stage).toHaveAttribute('tabindex', '-1')
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('two.png')
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('close-viewer')
  await page.locator('curation-media-viewer [data-action="media-prev"]').focus()
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('media-next')

  // Roving thumbnails follow keyboard navigation.
  await page.locator('curation-media-viewer .media-viewer__thumb[aria-current="true"]').focus()
  await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('3 of 3')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('one.png')
  await expect(page.locator('curation-media-viewer .media-viewer__thumb[tabindex="0"]')).toHaveAttribute('aria-label', 'one.png')
  await page.keyboard.press('ArrowLeft')
  await expect(counter).toHaveText('2 of 3')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('two.png')
  await expect(live).toHaveText('two.png, 2 of 3')

  // Vertical wheel moves one slide per gesture with a cooldown.
  const stageBox = await stage.boundingBox()
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2)
  await page.mouse.wheel(0, 120)
  await expect(counter).toHaveText('3 of 3')
  await page.waitForTimeout(350)
  await page.mouse.wheel(0, -120)
  await expect(counter).toHaveText('2 of 3')

  // Mouse drag still advances one item using the 60px threshold.
  await page.mouse.move(stageBox.x + stageBox.width / 2 - 40, stageBox.y + stageBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(stageBox.x + stageBox.width / 2 + 80, stageBox.y + stageBox.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect(counter).toHaveText('1 of 3')

  // A touch drag/fling moves exactly one slide regardless of travel distance.
  const flingTouch = async (fromX, toX, steps = 4) => {
    const box = await stage.boundingBox()
    const y = box.y + box.height / 2
    const fire = (type, x) => stage.evaluate((el, args) => {
      el.dispatchEvent(new PointerEvent(args.type, {
        bubbles: true,
        cancelable: true,
        pointerId: 88,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: args.type === 'pointerup' ? 0 : 1,
        clientX: args.x,
        clientY: args.y
      }))
    }, { type, x, y })
    await fire('pointerdown', fromX)
    for (let step = 1; step <= steps; step += 1) {
      await page.waitForTimeout(15)
      await fire('pointermove', fromX + ((toX - fromX) * step) / steps)
    }
    await page.waitForTimeout(15)
    await fire('pointerup', toX)
  }
  await flingTouch(stageBox.x + stageBox.width - 30, stageBox.x + 30)
  await expect(counter).toHaveText('2 of 3')
  await expect.poll(() => stage.evaluate((el) => {
    const active = el.querySelector('.media-viewer__slide[data-active="true"]')
    return active ? Math.abs(el.scrollLeft - active.offsetLeft) : 999
  })).toBeLessThanOrEqual(1)
  await flingTouch(stageBox.x + 30, stageBox.x + stageBox.width - 30)
  await expect(counter).toHaveText('1 of 3')
  await expect.poll(() => stage.evaluate((el) => {
    const active = el.querySelector('.media-viewer__slide[data-active="true"]')
    return active ? Math.abs(el.scrollLeft - active.offsetLeft) : 999
  })).toBeLessThanOrEqual(1)

  // Double-click zoom toggles around the image, disables snapping, and announces.
  const preview = page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')
  await preview.dblclick({ position: { x: 30, y: 30 } })
  await expect(zoomLabel).toHaveText('2.5×')
  const zoomed = await stage.evaluate((el) => {
    const style = getComputedStyle(el)
    return { snap: style.scrollSnapType, overflow: style.overflowX, touch: style.touchAction }
  })
  expect(zoomed.snap).toBe('none')
  expect(zoomed.overflow).toBe('hidden')
  expect(zoomed.touch).toBe('none')
  await expect(live).toHaveText('Zoom 2.5×')
  await page.keyboard.press('0')
  await expect(zoomLabel).toHaveText('1×')
  await expect(live).toHaveText('Zoom 1×')
  await expect(stage).toHaveCSS('scroll-snap-type', 'x mandatory')

  // Resizing realigns the active slide.
  await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('2 of 3')
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect.poll(() => stage.evaluate((el) => {
    const active = el.querySelector('.media-viewer__slide[data-active="true"]')
    return active ? Math.abs(el.scrollLeft - active.offsetLeft) : 999
  })).toBeLessThanOrEqual(1)

  // Touch swipe-down: a short drag snaps back; a long one dismisses.
  const dragTouch = async (fromY, toY, stepDelay = 40, steps = 4, handoffCapture = false) => {
    const box = await stage.boundingBox()
    const x = box.x + box.width / 2
    const fire = (type, y) => stage.evaluate((el, args) => {
      el.dispatchEvent(new PointerEvent(args.type, {
        bubbles: true,
        cancelable: true,
        pointerId: 77,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: args.type === 'pointerup' ? 0 : 1,
        clientX: args.x,
        clientY: args.y
      }))
    }, { type, x, y })
    await fire('pointerdown', box.y + fromY)
    for (let step = 1; step <= steps; step += 1) {
      await page.waitForTimeout(stepDelay)
      await fire('pointermove', box.y + fromY + ((toY - fromY) * step) / steps)
      if (handoffCapture && step === 1) {
        await stage.evaluate((el) => {
          const child = el.querySelector('.media-viewer__preview:not([hidden])') ?? el.firstElementChild
          child?.dispatchEvent(new PointerEvent('lostpointercapture', {
            bubbles: true,
            pointerId: 77,
            pointerType: 'touch'
          }))
        })
      }
    }
    await page.waitForTimeout(stepDelay)
    await fire('pointerup', box.y + toY)
  }
  await dragTouch(90, 145)
  await page.waitForTimeout(320)
  await expect(viewer).toBeVisible()
  await expect(counter).toHaveText('2 of 3')
  await dragTouch(90, 420, 40, 4, true)
  await expect(viewer).toBeHidden({ timeout: 5_000 })

  // Reopening the viewer starts with a clean live region and still announces changes.
  await expect(live).toHaveText('')
  await tiles.nth(1).click()
  await expect(viewer).toBeVisible()
  await expect(live).toHaveText('')
  await page.keyboard.press('ArrowRight')
  await expect(live).toHaveText('one.png, 3 of 3')
})

test('media viewer delete confirms, handles failure, advances and restores focus @curation', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  const viewer = page.locator('media-viewer-panel .media-viewer')
  const counter = page.locator('curation-media-viewer [data-counter="true"]')
  const title = page.locator('curation-media-viewer [data-media-title="true"]')
  const live = page.locator('media-viewer-panel .media-viewer__live')
  const tiles = page.locator('media-grid-view button.media-tile')
  const png = solidPng(640, 480)
  await seedMessageAttachments(page, [
    { name: 'first.png', mimeType: 'image/png', buffer: png },
    { name: 'second.png', mimeType: 'image/png', buffer: png },
    { name: 'third.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(3)
  await page.locator('media-grid-view button.media-tile[aria-label^="Photo: second.png"]').click()
  await expect(viewer).toBeVisible()
  await expect(counter).toHaveText('2 of 3')
  await expect(title).toHaveText('second.png')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('close-viewer')

  const modal = page.locator('ui-modal .ui-modal')
  const errorLine = modal.locator('.ui-modal__error')
  await page.locator('curation-media-viewer [data-action="delete-media"]').click()
  await expect(modal).toBeVisible()
  await expect(modal.locator('.ui-modal__title')).toHaveText('Delete media?')
  await expect(modal).toContainText("can't be undone")
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Cancel')

  // Viewer shortcuts are suspended while the confirmation is open.
  await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('2 of 3')

  // Android hardware Back cancels the confirmation without navigating.
  await expect.poll(() => page.evaluate(() => typeof window.Capacitor?.Plugins?.App?.notifyListeners === 'function')).toBe(true)
  await page.evaluate(() => window.Capacitor.Plugins.App.notifyListeners('backButton', { canGoBack: true }))
  await expect(modal).toBeHidden()
  await expect(viewer).toBeVisible()
  await expect(counter).toHaveText('2 of 3')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('delete-media')

  await page.locator('curation-media-viewer [data-action="delete-media"]').click()
  await expect(modal).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await expect(viewer).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('delete-media')

  // A failed local delete keeps the dialog open with an inline error.
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const userId = ctx.auth?.session?.()?.user_id ?? '__anon__'
    const session = await ctx.storage.openSqlite(userId)
    window.__patchedSession = session
    window.__origAttachmentRemove = session.repos.attachments.remove
    session.repos.attachments.remove = async () => { throw new Error('disk full') }
  })
  await page.locator('curation-media-viewer [data-action="delete-media"]').click()
  await expect(modal).toBeVisible()
  await modal.locator('[data-modal-confirm]').click()
  await expect(errorLine).toHaveText("Couldn't delete this item. Try again.")
  await expect(modal).toBeVisible()
  await expect(counter).toHaveText('2 of 3')

  await page.evaluate(() => {
    window.__patchedSession.repos.attachments.remove = window.__origAttachmentRemove
    delete window.__origAttachmentRemove
    delete window.__patchedSession
  })
  await modal.locator('[data-modal-confirm]').click()
  await expect(modal).toBeHidden()
  await expect(viewer).toBeVisible()
  await expect(counter).toHaveText(/of 2$/)
  const advancedTitle = await title.textContent()
  expect(advancedTitle).not.toBe('second.png')
  expect(['first.png', 'third.png']).toContain(advancedTitle)
  const advancedCounter = await counter.textContent()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-action'))).toBe('close-viewer')
  await expect(live).toHaveText(`${advancedTitle}, ${advancedCounter}`)

  // Deleting the remaining items advances in place and then exits to the grid.
  for (let remaining = 2; remaining >= 1; remaining -= 1) {
    await page.locator('curation-media-viewer [data-action="delete-media"]').click()
    await expect(modal).toBeVisible()
    await modal.locator('[data-modal-confirm]').click()
    await expect(modal).toBeHidden()
    if (remaining > 1) await expect(viewer).toBeVisible()
    else await expect(viewer).toBeHidden()
  }
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(tiles).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => {
    const grid = document.querySelector('media-grid-view')
    return Boolean(grid && document.activeElement && grid.contains(document.activeElement))
  })).toBe(true)
  const activeClass = await page.evaluate(() => document.activeElement?.className || '')
  expect(activeClass).toContain('ui-panel__heading')
})

test('media viewer delete advance replaces history so Back does not reopen deleted media @curation', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  const viewer = page.locator('media-viewer-panel .media-viewer')
  const counter = page.locator('curation-media-viewer [data-counter="true"]')
  const title = page.locator('curation-media-viewer [data-media-title="true"]')
  const tiles = page.locator('media-grid-view button.media-tile')
  const png = solidPng(640, 480)
  await seedMessageAttachments(page, [
    { name: 'first.png', mimeType: 'image/png', buffer: png },
    { name: 'second.png', mimeType: 'image/png', buffer: png }
  ])
  await expect(tiles).toHaveCount(2)
  await page.locator('media-grid-view button.media-tile[aria-label^="Photo: first.png"]').click()
  await expect(viewer).toBeVisible()
  await expect(title).toHaveText('first.png')
  await expect(counter).toHaveText(/of 2$/)
  const deletedId = new URL(page.url()).searchParams.get('id')
  const historyLength = await page.evaluate(() => window.history.length)

  const modal = page.locator('ui-modal .ui-modal')
  await page.locator('curation-media-viewer [data-action="delete-media"]').click()
  await expect(modal).toBeVisible()
  await modal.locator('[data-modal-confirm]').click()
  await expect(modal).toBeHidden()
  await expect(viewer).toBeVisible()
  await expect(title).toHaveText('second.png')
  await expect(counter).toHaveText('1 of 1')
  expect(await page.evaluate(() => window.history.length)).toBe(historyLength)

  await page.goBack()
  await expect(viewer).toBeHidden()
  await expect(page.locator('media-viewer-panel')).not.toContainText('Media item not found')
  expect(page.url()).not.toContain(deletedId)
  await expect(tiles).toHaveCount(1)
})

test('media viewer prefetches adjacent images unless Data Saver is on @curation', async ({ page }) => {
  const requests = []
  await page.route(/\/api\/v1\/attachments\/([^/?]+)/, async (route) => {
    requests.push(decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()))
    await route.fulfill({ status: 404, body: '' })
  })
  const openViewerAtMid = async () => {
    await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
    await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('media-grid-view')).toContainText('3 media items')
    await page.evaluate(() => {
      const ctx = document.querySelector('surface-host')._resolvedClientContext
      ctx.router.navigate({
        rail: 'core.media',
        list: 'media',
        detail: 'media-viewer',
        id: 'pf-mid',
        params: {}
      })
    })
    await expect(page.locator('media-viewer-panel .media-viewer')).toBeVisible()
    await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('2 of 3')
  }
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const userId = ctx.auth.session()?.user_id ?? '__anon__'
    const db = await ctx.storage.openCuration(userId)
    const sqlite = await ctx.storage.openSqlite(userId)
    const now = Date.now()
    await sqlite.repos.rooms.upsert({
      room_id: 'general',
      name: 'general',
      created_at: now,
      updated_at: now
    })
    await sqlite.repos.messages.upsert({
      message_id: 'pf-msg',
      room_id: 'general',
      sender_id: 'user-test',
      sender_type: 'user',
      epoch: 0,
      seq: 0,
      content_type: 'application',
      ciphertext: new Uint8Array(),
      plaintext: 'prefetch',
      reply_to: null,
      edit_of: null,
      edit_sequence: 0,
      send_state: 'sent',
      created_at: now
    })
    for (const [index, id] of ['pf-new', 'pf-mid', 'pf-old'].entries()) {
      await db.put('attachments', id, {
        id,
        name: `${id}.png`,
        mimeType: 'image/png',
        size: 1024,
        serverAttachmentId: `serv-${id}`,
        inputKey: 'faketoken',
        roomId: 'general',
        messageId: 'pf-msg',
        sender: 'Tester',
        createdAt: now - index * 1000
      })
    }
  })
  await page.reload()
  await openViewerAtMid()
  await expect.poll(() => requests.includes('serv-pf-old') && requests.includes('serv-pf-new')).toBe(true)
  expect(requests).toContain('serv-pf-mid')

  requests.length = 0
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true, effectiveType: '4g' }
    })
  })
  await page.reload()
  await openViewerAtMid()
  await expect.poll(() => requests.includes('serv-pf-mid')).toBe(true)
  await page.waitForTimeout(400)
  expect(requests).not.toContain('serv-pf-old')
  expect(requests).not.toContain('serv-pf-new')
})

test('media viewer audio controls clear navigation arrows @responsive @curation', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await seedMessageAttachments(page, [
    { name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(44) },
    { name: 'neighbour.png', mimeType: 'image/png', buffer: solidPng(320, 240) }
  ])
  await expect(page.locator('media-grid-view button.media-tile')).toHaveCount(2)
  await page.locator('media-grid-view button.media-tile[data-kind="audio"]').click()
  await expect(viewer).toBeVisible()
  const player = page.locator('curation-media-viewer ui-media-player.media-viewer__audio-player .ui-player')
  await expect(player).toBeVisible()
  const audio = page.locator('curation-media-viewer audio.media-viewer__preview:not([hidden])')
  await expect(audio).not.toHaveAttribute('controls', /.*/)
  await expect(player.locator('[data-action="player-play"] ui-icon')).toHaveAttribute('name', /^(play|danger-triangle)$/)
  await expect(player.locator('[data-action="player-mute"] ui-icon')).toHaveAttribute('name', 'volume-loud')
  const geometry = await page.evaluate(() => {
    const playerEl = document.querySelector('curation-media-viewer ui-media-player.media-viewer__audio-player .ui-player')
    const playerRect = playerEl.getBoundingClientRect()
    const navRects = [...document.querySelectorAll('curation-media-viewer .media-viewer__nav')]
      .filter((el) => !el.hidden && el.getClientRects().length > 0)
      .map((el) => {
        const rect = el.getBoundingClientRect()
        return { left: rect.left, right: rect.right, width: rect.width }
      })
    return {
      audio: { left: playerRect.left, right: playerRect.right, width: playerRect.width },
      navs: navRects
    }
  })
  expect(geometry.audio.width).toBeGreaterThan(180)
  expect(geometry.navs.length).toBeGreaterThan(0)
  for (const nav of geometry.navs) {
    expect(nav.right <= geometry.audio.left || nav.left >= geometry.audio.right).toBe(true)
  }
})

test('media viewer hides zoom controls for audio items @curation', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  await seedMessageAttachments(page, [
    { name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(44) }
  ])
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await page.locator('media-grid-view button.media-tile[data-kind="audio"]').click()
  await expect(viewer).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('1 of 1')
  await expect(page.locator('curation-media-viewer ui-media-player.media-viewer__audio-player .ui-player')).toBeVisible()
  await expect(page.locator('curation-media-viewer audio.media-viewer__preview:not([hidden])')).not.toHaveAttribute('controls', /.*/)
  await expect(page.locator('curation-media-viewer .media-viewer__zoom')).toBeHidden()
  await expect(page.locator('curation-media-viewer img.media-viewer__preview:not([hidden])')).toHaveCount(0)
})

test('media viewer virtualizes and centers a long horizontal thumbnail strip @curation @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('0 media items')

  // Seed 120 media rows so the strip must virtualize horizontally.
  const seeded = await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const userId = ctx.auth.session()?.user_id ?? '__anon__'
    const db = await ctx.storage.openCuration(userId)
    const sqlite = await ctx.storage.openSqlite(userId)
    const now = Date.now()
    await sqlite.repos.rooms.upsert({
      room_id: 'general',
      name: 'general',
      created_at: now,
      updated_at: now
    })
    await sqlite.repos.messages.upsert({
      message_id: 'bulk-msg',
      room_id: 'general',
      sender_id: 'user-test',
      sender_type: 'user',
      epoch: 0,
      seq: 0,
      content_type: 'application',
      ciphertext: new Uint8Array(),
      plaintext: 'bulk',
      reply_to: null,
      edit_of: null,
      edit_sequence: 0,
      send_state: 'sent',
      created_at: now
    })
    for (let index = 0; index < 120; index++) {
      await db.put('attachments', `bulk-${index}`, {
        id: `bulk-${index}`,
        name: `bulk-${String(index).padStart(3, '0')}.png`,
        mimeType: 'image/png',
        size: 1000 + index,
        roomId: 'general',
        messageId: 'bulk-msg',
        sender: 'Tester',
        createdAt: now - index * 1000
      })
    }
    return (await db.getAll('attachments')).length
  })
  expect(seeded).toBe(120)
  // Rows were seeded out-of-band; reload so the view re-reads storage.
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('media-grid-view')).toContainText('120 media items')
  await page.locator('media-grid-view [data-filter="photo"]').click()
  await page.locator('media-grid-view [data-filter="all"]').click()
  await expect(page.locator('media-grid-view button.media-tile')).toHaveCount(120)

  await page.evaluate(() => {
    document.querySelector('surface-host')._resolvedClientContext.router.navigate({
      rail: 'core.media',
      list: 'media',
      detail: 'media-viewer',
      id: 'bulk-60',
      params: {}
    })
  })
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await expect(viewer).toBeVisible()
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('61 of 120')
  const stripList = page.locator('.media-viewer__strip-list')
  const thumbs = stripList.locator('button.media-viewer__thumb')
  await expect.poll(() => thumbs.count()).toBeGreaterThan(10)
  expect(await thumbs.count()).toBeLessThan(40)
  await expect.poll(() => stripList.evaluate((el) => {
    const current = el.querySelector('button.media-viewer__thumb[aria-current="true"]')
    if (!current) return Infinity
    const rect = el.getBoundingClientRect()
    const currentRect = current.getBoundingClientRect()
    return Math.abs((currentRect.x + currentRect.width / 2) - (rect.x + rect.width / 2))
  })).toBeLessThanOrEqual(1)
  const metrics = await stripList.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const current = el.querySelector('button.media-viewer__thumb[aria-current="true"]')
    const currentRect = current?.getBoundingClientRect()
    const buttons = [...el.querySelectorAll('button.media-viewer__thumb')]
    const firstRect = buttons[0]?.getBoundingClientRect()
    const secondRect = buttons[1]?.getBoundingClientRect()
    return {
      scrollLeft: el.scrollLeft,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      listCenter: rect.x + rect.width / 2,
      currentCenter: currentRect ? currentRect.x + currentRect.width / 2 : null,
      gap: firstRect && secondRect ? secondRect.left - (firstRect.left + firstRect.width) : null,
      rowTopSpread: Math.max(...buttons.map((button) => button.getBoundingClientRect().top)) -
        Math.min(...buttons.map((button) => button.getBoundingClientRect().top))
    }
  })
  expect(metrics.scrollWidth).toBe(120 * 60 + 119 * 6)
  expect(metrics.scrollLeft).toBeGreaterThan(0)
  expect(metrics.clientWidth).toBeLessThan(metrics.scrollWidth)
  expect(metrics.currentCenter).not.toBeNull()
  expect(Math.abs(metrics.currentCenter - metrics.listCenter)).toBeLessThanOrEqual(1)
  expect(Math.abs(metrics.gap - 6)).toBeLessThanOrEqual(1)
  expect(metrics.rowTopSpread).toBeLessThanOrEqual(1)

  // Scrolling to the end swaps the virtual window without rendering all 120.
  await stripList.evaluate((el) => { el.scrollLeft = el.scrollWidth })
  await expect.poll(async () => thumbs.last().getAttribute('aria-label')).toBe('bulk-119.png')
  expect(await thumbs.count()).toBeLessThan(40)
  await thumbs.last().click()
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('120 of 120')
  await expect(stripList.locator('button.media-viewer__thumb[aria-current="true"]'))
    .toHaveAttribute('aria-label', 'bulk-119.png')
})

test('a room created as a 1:1 shows the conversation block and toggles blocking the peer @chat @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    // The encrypted room metadata (which carries the 1:1 marker) needs it.
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))

  // A deterministic OPRF so the username resolves without a backend.
  const { blindEvaluate } = await import('../src/lib/oprf.js')
  const { bytesToBase64Url, base64UrlToBytes, resolveUsernameKeys } = await import('../src/lib/auth/auth-client.js')
  const { ristretto255 } = await import('@noble/curves/ed25519.js')
  const SECRET = new Uint8Array(32).fill(7)
  const evaluate = (blinded) =>
    bytesToBase64Url(blindEvaluate(SECRET, ristretto255.Point.fromBytes(base64UrlToBytes(blinded))).toBytes())
  const lookupToken = (await resolveUsernameKeys('alex', async (_url, options) => ({
    ok: true,
    status: 200,
    json: async () => ({ evaluated: evaluate(JSON.parse(options.body).blinded) })
  }))).lookupToken

  await page.route('**/api/v1/oprf/blind', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ evaluated: evaluate(route.request().postDataJSON().blinded) })
  }))
  await page.route('**/api/v1/users/lookup', (route) => {
    const known = route.request().postDataJSON()?.username_token === lookupToken
    return route.fulfill({
      status: known ? 200 : 404,
      contentType: 'application/json',
      body: JSON.stringify(known ? { user_id: 'u-peer' } : { error: 'not_found' })
    })
  })

  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').click()
  const createDialog = page.locator('chat-room-create')
  await createDialog.locator('[data-testid="member-search"] input').fill('alex')
  await createDialog.locator('[data-action="add-member"]').click()
  await expect(createDialog.locator('.room-create__member')).toHaveCount(1)
  await createDialog.locator('[data-modal-confirm]').click()
  await expect(createDialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('alex')
  const directRoomId = await page.locator('chat-room-header').getAttribute('room-id')
  const directMetadata = await page.evaluate(async (id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return ctx.chat.roomMetadata(id)
  }, directRoomId)
  expect(directMetadata.direct).toBe(true)
  expect(directMetadata.name_auto).toBe(true)
  expect(directMetadata.member_names['u-peer']).toBe('alex')
  expect(directMetadata.name).toBe('alex')

  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      members: [
        { type: 'user', user_id: 'user-test', role: 'owner' },
        { type: 'user', user_id: 'u-peer', role: 'member', display_name: 'Peer Person' }
      ],
      next_cursor: null
    })
  }))

  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  // A room created for one peer is presented as a conversation, not a member list.
  // The username remembered while adding the peer takes precedence over the later server name.
  await expect(dialog.locator('[data-action="open-room-members"]')).toBeHidden()
  await expect(dialog.locator('[data-action="open-room-invite"]')).toBeHidden()
  const directPage = await openRoomPage(page, 'direct')
  await expect(directPage.locator('[data-direct-peer="true"]')).toHaveText('alex')

  const blockBtn = directPage.locator('[data-action="block-peer"]')
  await expect(blockBtn).toHaveText('Block')
  await blockBtn.click()
  await expect(blockBtn).toHaveText('Unblock')
  await blockBtn.click()
  await expect(blockBtn).toHaveText('Block')
})

test('room titles are viewer-relative for direct and auto-named rooms @chat', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'alice1' })
  }))
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').first().waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForFunction(() => Boolean(
    document.querySelector('surface-host')?._resolvedClientContext?.auth?.session?.()?.user_id
  ))
  const ids = await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const direct = await ctx.chat.createRoom('Alice')
    await ctx.chat.updateRoomMetadata(direct.id, {
      name: 'Alice',
      direct: true,
      name_auto: true,
      created_by: 'bob123',
      member_names: { bob123: 'Bob', alice1: 'Alice' }
    })
    const group = await ctx.chat.createRoom('Alice + Carol')
    await ctx.chat.updateRoomMetadata(group.id, {
      name: 'Alice + Carol',
      name_auto: true,
      member_names: { alice1: 'Alice', bob123: 'Bob', carol1: 'Carol' }
    })
    const custom = await ctx.chat.createRoom('Design Team')
    await ctx.chat.updateRoomMetadata(custom.id, { name: 'Design Team', name_auto: false })
    return { directId: direct.id, groupId: group.id, customId: custom.id }
  })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, (route) => {
    const direct = route.request().url().includes(ids.directId)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        members: direct
          ? [
              { type: 'user', user_id: 'alice1', role: 'owner' },
              { type: 'user', user_id: 'bob123', role: 'member', display_name: 'Bob' }
            ]
          : [
              { type: 'user', user_id: 'alice1', role: 'owner' },
              { type: 'user', user_id: 'bob123', role: 'member', display_name: 'Bob' },
              { type: 'user', user_id: 'carol1', role: 'member', display_name: 'Carol' }
            ],
        next_cursor: null
      })
    })
  })

  await page.goto('/app/?rail=core.chat&list=chats')
  await expect(page.locator('chat-room-list ui-list-item[label="Bob"]')).toBeVisible()
  await expect(page.locator('chat-room-list ui-list-item[label="Bob + Carol"]')).toBeVisible()
  await expect(page.locator('chat-room-list ui-list-item[label="Design Team"]')).toBeVisible()
  await expect(page.locator('chat-room-list ui-list-item[label="Alice"]')).toHaveCount(0)

  // Direct room: the viewer's own name in legacy metadata never appears; the
  // other participant's avatar/header/settings/call target all say Bob.
  await page.locator(`chat-room-list button.c-list-btn[data-room-id="${ids.directId}"]`).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Bob')
  await page.locator('[data-action="room-settings"]').click()
  const settings = page.getByRole('dialog', { name: 'Room settings' })
  await expect(settings).toBeVisible()
  const directPage = await openRoomPage(page, 'direct')
  await expect(directPage.locator('[data-direct-peer="true"]')).toHaveText('Bob')
  await backRoomPage(page)
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(settings).toBeHidden()

  await page.locator('[data-action="room-voice-call"]').click()
  const preCall = page.getByRole('dialog', { name: 'Start a call' })
  await expect(preCall).toBeVisible()
  await expect(preCall.locator(`.precall-target-row[data-room-id="${ids.directId}"]`)).toContainText('Bob')
  await preCall.getByRole('button', { name: 'Cancel' }).click()

  // Auto-named group: unchanged rename keeps viewer-relative auto naming;
  // an edited name becomes a shared custom name.
  await page.locator(`chat-room-list button.c-list-btn[data-room-id="${ids.groupId}"]`).click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Bob + Carol')
  await page.locator('[data-action="room-settings"]').click()
  await expect(settings).toBeVisible()
  let customize = await openRoomPage(page, 'customize')
  await expect(customize.locator('input[name="roomName"]')).toHaveValue('Bob + Carol')
  await customize.locator('[data-action="rename-room"]').click()
  await expect(settings).toBeHidden()
  await expect(page.locator('chat-room-header h2')).toHaveText('Bob + Carol')
  const stillAuto = await page.evaluate(async (id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return (await ctx.chat.roomMetadata(id)).name_auto
  }, ids.groupId)
  expect(stillAuto).toBe(true)

  await page.locator('[data-action="room-settings"]').click()
  await expect(settings).toBeVisible()
  customize = await openRoomPage(page, 'customize')
  await expect(customize.locator('input[name="roomName"]')).toHaveValue('Bob + Carol')
  await customize.locator('input[name="roomName"]').fill('Team Room')
  await customize.locator('[data-action="rename-room"]').click()
  await expect(settings).toBeHidden()
  await expect(page.locator('chat-room-header h2')).toHaveText('Team Room')
  await expect(page.locator('chat-room-list ui-list-item[label="Team Room"]')).toBeVisible()
  const customMetadata = await page.evaluate(async (id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return ctx.chat.roomMetadata(id)
  }, ids.groupId)
  expect(customMetadata.name).toBe('Team Room')
  expect(customMetadata.name_auto).toBe(false)
})

test('peer user avatars render in chat, members, and incoming calls @chat @calls', async ({ page }) => {
  const { encryptAttachment, bytesToBase64Url } = await import('../src/lib/c2sp.js')
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0YcAAAAASUVORK5CYII=',
    'base64'
  ))
  const encrypted = await encryptAttachment(png, { purpose: 'user-avatar', roomId: '' })
  const avatarMeta = {
    id: 'att-peer-avatar',
    serverAttachmentId: 'att-peer-avatar',
    inputKey: bytesToBase64Url(encrypted.inputKey),
    originalPlaintextSize: encrypted.originalPlaintextSize,
    mimeType: 'image/png',
    purpose: 'user-avatar',
    roomId: ''
  }
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route(/\/api\/v1\/attachments\/att-peer-avatar$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/octet-stream',
    body: Buffer.from(encrypted.ciphertext)
  }))
  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  const roomId = await page.evaluate(async ({ meta }) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const room = await ctx.chat.createRoom('Alice Morgan')
    const db = await ctx.storage.openSqlite('user-test')
    await db.repos.users.upsert({
      user_id: 'u-peer',
      display_name: 'Alice Morgan',
      avatar_file_id: 'att-peer-avatar',
      avatar_meta: JSON.stringify(meta),
      updated_at: Date.now()
    })
    await db.repos.messages.upsert({
      message_id: 'm-peer-1',
      room_id: room.id,
      sender_id: 'u-peer',
      sender_type: 'user',
      epoch: 1,
      seq: 1,
      content_type: 'application',
      ciphertext: new Uint8Array(),
      plaintext: 'Hello from Alice',
      reply_to: null,
      edit_of: null,
      edit_sequence: 0,
      send_state: 'sent',
      created_at: Date.now()
    })
    return room.id
  }, { meta: avatarMeta })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      members: [
        { type: 'user', user_id: 'user-test', role: 'owner' },
        { type: 'user', user_id: 'u-peer', display_name: 'Alice Morgan', role: 'member' }
      ],
      next_cursor: null
    })
  }))

  await page.evaluate((id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat', id })
  }, roomId)
  const threadAvatar = page.locator('.chat-msg__avatar img')
  await expect(threadAvatar).toBeVisible()
  await expect(threadAvatar).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => threadAvatar.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)

  // Mention suggestion rows resolve the same peer avatar.
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('@Ali')
  const mentionAvatar = page.locator('.composer-mentions__row[data-user-id="u-peer"] .composer-mentions__avatar-img')
  await expect(mentionAvatar).toBeVisible()
  await expect(mentionAvatar).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => mentionAvatar.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)

  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=room-members`)
  const membersDialog = page.getByRole('dialog', { name: 'Room members' })
  await expect(membersDialog).toBeVisible()
  const peerProfile = membersDialog.locator('ui-profile[data-user-id="u-peer"]')
  await expect(peerProfile).toHaveAttribute('avatar-src', /^blob:/)
  const memberAvatar = peerProfile.locator('img')
  await expect(memberAvatar).toBeVisible()
  await expect.poll(() => memberAvatar.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)

  await page.reload()
  await page.locator('[data-action="create-room"]').waitFor()
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.call.receiveIncoming({
      callId: 'call-avatar',
      roomId: 'room-avatar',
      roomName: 'Lounge',
      callerName: 'Alice Morgan',
      callerUserId: 'u-peer',
      mode: 'voice'
    })
  })
  const incomingAvatar = page.locator('calls-incoming .incoming-avatar__img')
  await expect(incomingAvatar).toBeVisible()
  await expect(incomingAvatar).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => incomingAvatar.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)

  // Removing the cached peer avatar returns every surface to initials.
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const db = await ctx.storage.openSqlite('user-test')
    await db.repos.users.upsert({
      user_id: 'u-peer',
      display_name: 'Alice Morgan',
      avatar_file_id: null,
      avatar_meta: null,
      updated_at: Date.now()
    })
  })
  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
  await expect(page.locator('.chat-msg__avatar')).toContainText('AM')
  await expect(page.locator('.chat-msg__avatar img')).toBeHidden()
})

test('user.updated refreshes the signed-in profile and avatar live @settings @realtime', async ({ page }) => {
  const { encryptAttachment, bytesToBase64Url } = await import('../src/lib/c2sp.js')
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0YcAAAAASUVORK5CYII=',
    'base64'
  ))
  const encrypted = await encryptAttachment(png, { purpose: 'user-avatar', roomId: '' })
  const avatarMeta = {
    id: 'att-self-avatar',
    serverAttachmentId: 'att-self-avatar',
    inputKey: bytesToBase64Url(encrypted.inputKey),
    originalPlaintextSize: encrypted.originalPlaintextSize,
    mimeType: 'image/png',
    purpose: 'user-avatar',
    roomId: ''
  }
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    window.__ws = []
    window.WebSocket = class {
      constructor(url) {
        this.url = String(url)
        this.readyState = 0
        this.listeners = new Map()
        window.__ws.push(this)
      }
      addEventListener(type, callback) {
        if (!this.listeners.has(type)) this.listeners.set(type, [])
        this.listeners.get(type).push(callback)
      }
      send() {}
      close() { this.readyState = 3 }
      emit(type, payload = {}) {
        for (const callback of this.listeners.get(type) ?? []) callback(payload)
      }
      emitFrame(frame) {
        this.emit('message', { data: JSON.stringify(frame) })
      }
    }
  })
  let me = { id: 'user-test' }
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(me)
  }))
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      version: '3.0.6',
      websocket: { url: 'wss://ws.atoll.test', protocol: 'pusher-v7', app_key: 'app1' }
    })
  }))
  await page.route('**/ws/auth', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ auth: 'test:signature' })
  }))
  await page.route(/\/api\/v1\/attachments\/att-self-avatar$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/octet-stream',
    body: Buffer.from(encrypted.ciphertext)
  }))

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__ws.length)).toBeGreaterThan(0)
  const sealed = await page.evaluate(async (meta) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return {
      encryptedDisplay: await ctx.auth.sealProfile('Alice Rivera'),
      profile: await ctx.auth.sealProfile(JSON.stringify({ schema_version: 1, avatar_meta: meta }))
    }
  }, avatarMeta)
  me = {
    id: 'user-test',
    encrypted_display: sealed.encryptedDisplay,
    profile: sealed.profile,
    avatar_file_id: 'att-self-avatar'
  }
  await page.evaluate(() => {
    const ws = window.__ws.at(-1)
    ws.readyState = 1
    ws.emit('open')
    ws.emitFrame({ event: 'pusher:connection_established', data: { socket_id: '1.1' } })
    ws.emitFrame({
      event: 'user.updated',
      channel: 'private-user-user-test',
      data: { user_id: 'user-test', profile_version: 2 }
    })
  })
  await expect(page.locator('[data-profile-name="true"]')).toContainText('Alice Rivera')
  const profileAvatar = page.locator('[data-testid="account-edit-avatar"] ui-avatar img')
  await expect(profileAvatar).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => profileAvatar.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)
  const railAvatar = page.locator('[data-testid="rail-avatar"] img')
  await expect(railAvatar).toBeVisible()
  await expect(railAvatar).toHaveAttribute('src', /^blob:/)
})

test('1:1 room surfaces use the peer avatar and group defaults compose member avatars @chat @calls', async ({ page }) => {
  const { encryptAttachment, bytesToBase64Url } = await import('../src/lib/c2sp.js')
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0YcAAAAASUVORK5CYII=',
    'base64'
  ))
  const encrypted = await encryptAttachment(png, { purpose: 'user-avatar', roomId: '' })
  const avatarMeta = {
    id: 'att-peer-avatar',
    serverAttachmentId: 'att-peer-avatar',
    inputKey: bytesToBase64Url(encrypted.inputKey),
    originalPlaintextSize: encrypted.originalPlaintextSize,
    mimeType: 'image/png',
    purpose: 'user-avatar',
    roomId: ''
  }
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await page.route(/\/api\/v1\/attachments\/att-peer-avatar$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/octet-stream',
    body: Buffer.from(encrypted.ciphertext)
  }))
  await page.goto('/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  const ids = await page.evaluate(async ({ meta }) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const direct = await ctx.chat.createRoom('Alice Morgan')
    await ctx.chat.updateRoomMetadata(direct.id, { name: 'Alice Morgan', direct: true })
    const group = await ctx.chat.createRoom('Team')
    const db = await ctx.storage.openSqlite('user-test')
    for (const userId of ['u-peer', 'u-a']) {
      await db.repos.users.upsert({
        user_id: userId,
        display_name: userId === 'u-peer' ? 'Alice Morgan' : 'Alex',
        avatar_file_id: 'att-peer-avatar',
        avatar_meta: JSON.stringify(meta),
        updated_at: Date.now()
      })
    }
    return { directId: direct.id, groupId: group.id }
  }, { meta: avatarMeta })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, (route) => {
    const group = route.request().url().includes(ids.groupId)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        members: group
          ? [
              { type: 'user', user_id: 'user-test', role: 'owner' },
              { type: 'user', user_id: 'u-a', role: 'member' }
            ]
          : [
              { type: 'user', user_id: 'user-test', role: 'owner' },
              { type: 'user', user_id: 'u-peer', role: 'member' }
            ],
        next_cursor: null
      })
    })
  })

  await page.goto('/app/?rail=core.chat&list=chats')
  const directRow = page.locator('chat-room-list ui-list-item', { hasText: 'Alice Morgan' })
  await expect(directRow).toHaveAttribute('avatar-src', /^blob:/)
  const groupRow = page.locator('chat-room-list ui-list-item', { hasText: 'Team' })
  await expect(groupRow).toHaveAttribute('avatar-src', /^data:image\/png/)

  await page.evaluate((id) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat', id })
  }, ids.directId)
  const headerImg = page.locator('chat-room-header ui-avatar img')
  await expect(headerImg).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => headerImg.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)

  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({ rail: 'core.calls', list: 'calls', detail: 'call' })
  })
  await page.locator('[data-action="start-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  const targetRow = dialog.locator('.precall-target-row', { hasText: 'Alice Morgan' })
  await expect(targetRow.locator('.precall-target-row__avatar img')).toHaveAttribute('src', /^blob:/)
})

test('profile avatar uploads, crops, saves, and removes with initials fallback @settings @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  const patches = []
  let uploads = 0
  let deletes = 0
  let currentAvatarId = null
  await page.route(/\/api\/v1\/users\/me$/, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'user-test',
          encrypted_display: null,
          profile: null,
          avatar_file_id: currentAvatarId
        })
      })
      return
    }
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON()
      patches.push(body)
      if (Object.prototype.hasOwnProperty.call(body, 'profile')) {
        currentAvatarId = body.profile ? 'att-user-1' : null
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'user-test',
          profile: body.profile ?? null,
          avatar_file_id: currentAvatarId
        })
      })
      return
    }
    await route.continue()
  })
  await page.route(/\/api\/v1\/users\/me\/avatar$/, async (route) => {
    if (route.request().method() === 'POST') {
      uploads += 1
      currentAvatarId = 'att-user-1'
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'att-user-1' })
      })
      return
    }
    if (route.request().method() === 'DELETE') {
      deletes += 1
      await route.fulfill({ status: 204, body: '' })
      return
    }
    await route.continue()
  })

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()

  // The profile hero uses the default chat wallpaper and centers the avatar
  // above the display name, both as independent edit buttons.
  const hero = page.locator('[data-testid="account-profile-hero"]')
  await expect(hero).toBeVisible()
  const backgroundImage = await hero.evaluate((el) => getComputedStyle(el).backgroundImage)
  expect(backgroundImage).toMatch(/wallpaper\/default_(light|dark)\.webp/)
  const [heroBox, avatarBox, nameBox] = await Promise.all([
    hero.boundingBox(),
    page.locator('[data-testid="account-edit-avatar"]').boundingBox(),
    page.locator('[data-testid="account-edit-display-name"]').boundingBox()
  ])
  expect(heroBox).toBeTruthy()
  expect(avatarBox).toBeTruthy()
  expect(nameBox).toBeTruthy()
  expect(Math.abs((avatarBox.x + avatarBox.width / 2) - (heroBox.x + heroBox.width / 2))).toBeLessThanOrEqual(2)
  expect(nameBox.y).toBeGreaterThanOrEqual(avatarBox.y + avatarBox.height)

  await page.locator('[data-testid="account-edit-avatar"]').click()
  await expect(page.getByRole('region', { name: 'Profile' })).toBeVisible()
  await expect(page.locator('profile-edit-view [data-action="choose-avatar"]')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('profile-edit-view')).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)

  await page.locator('[data-testid="account-edit-display-name"]').click()
  await expect(page.getByRole('region', { name: 'Profile' })).toBeVisible()
  await expect(page.locator('profile-edit-view form input')).toBeFocused()
  await page.locator('profile-edit-view form input').fill('Alice Rivera')

  const avatarBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    context.fillStyle = '#2563eb'
    context.fillRect(0, 0, 256, 256)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })
  await page.locator('profile-edit-view input[type="file"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(avatarBytes)
  })
  const apply = page.locator('profile-edit-view [data-action="apply-avatar-crop"]')
  await expect(apply).toBeVisible({ timeout: 15_000 })
  await apply.click()
  await expect(page.locator('profile-edit-view ui-avatar img')).toHaveAttribute('src', /^blob:/)
  await page.locator('profile-edit-view [data-modal-confirm]').click()
  await expect(page.locator('profile-edit-view')).toHaveCount(0)
  expect(uploads).toBe(1)
  expect(patches.length).toBe(1)
  expect(patches[0].encrypted_display).toBeTruthy()
  expect(patches[0].profile).toBeTruthy()
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar img')).toHaveAttribute('src', /^blob:/, { timeout: 15_000 })
  if (!isMobile) {
    await expect(page.locator('[data-testid="rail-avatar"] img')).toBeVisible()
    await expect(page.locator('[data-testid="rail-avatar"] img')).toHaveAttribute('src', /^blob:/)
  }

  // Removing clears the server reference and falls back to initials.
  await page.locator('[data-testid="account-edit-display-name"]').click()
  await page.locator('profile-edit-view [data-action="remove-avatar"]').click()
  await expect(page.locator('profile-edit-view ui-avatar img')).toBeHidden()
  await page.locator('profile-edit-view [data-modal-confirm]').click()
  await expect(page.locator('profile-edit-view')).toHaveCount(0)
  expect(deletes).toBe(1)
  expect(patches.length).toBe(2)
  expect(patches[1].profile).toBeNull()
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar img')).toBeHidden()
  await expect(page.locator('[data-testid="account-edit-avatar"] ui-avatar')).toContainText('AR')
})

test('profile save errors stay in the open modal for retry @settings', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, async (route) => {
    if (route.request().method() === 'PATCH') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'server_error', message: 'Boom' })
      })
      return
    }
    await route.continue()
  })
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()
  await page.locator('[data-action="edit-display-name"]').click()
  await expect(page.getByRole('region', { name: 'Profile' })).toBeVisible()
  await page.locator('profile-edit-view form input').fill('Retry Me')
  await page.locator('profile-edit-view [data-modal-confirm]').click()
  await expect(page.locator('profile-edit-view')).toHaveCount(1)
  await expect(page.locator('[data-testid="profile-edit-error"]')).toContainText('Could not save your profile')
})

test('settings Calls offers built-in ringtone options and a one-shot preview @settings @calls @responsive', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    window.__audio = []
    window.Audio = class {
      constructor(src) {
        this.src = src
        this.loop = false
        this.paused = true
        this.preload = ''
        window.__audio.push(this)
      }
      play() { this.paused = false; return Promise.resolve() }
      pause() { this.paused = true }
      removeAttribute() {}
      load() {}
      addEventListener() {}
    }
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=calls')
  await expect(page.locator('settings-section-calls')).toBeVisible()
  const select = page.locator('select[data-setting-key="ringtoneSound"]')
  await expect(select).toBeVisible()
  await expect(select.locator('option')).toHaveText(['Default'])
  await expect(select).toHaveValue('default')
  const preview = page.locator('[data-action="preview-ringtone"]')
  await expect(preview).toHaveText('Preview')

  // Preview plays the bundled custom tone once, never looping.
  await preview.click()
  await expect.poll(() => page.evaluate(() => window.__audio.map((audio) => ({
    src: audio.src, loop: audio.loop, paused: audio.paused
  })))).toEqual([
    { src: '/sounds/ringtone-default.wav', loop: false, paused: false }
  ])

  // Preview still works while actual incoming ringtones are switched off.
  await page.locator('[data-setting-key="ringtoneEnabled"]').click()
  await expect(page.locator('[data-setting-key="ringtoneEnabled"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await preview.click()
  await expect.poll(() => page.evaluate(() => window.__audio.map((audio) => ({
    src: audio.src, loop: audio.loop, paused: audio.paused
  })))).toEqual([
    { src: '/sounds/ringtone-default.wav', loop: false, paused: true },
    { src: '/sounds/ringtone-default.wav', loop: false, paused: false }
  ])

  // Leaving the Calls section stops any playing preview.
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.router.navigate({ rail: 'core.settings', list: 'settings', detail: 'settings-section', id: 'account' })
  })
  await expect(page.locator('settings-section-account')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__audio.at(-1)?.paused)).toBe(true)
})

test('settings dispatch uses canonical query-param routes, live settings, profile edit, and declarative extension settings @settings @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  const goSection = async (section) => {
    if (isMobile) {
      const subBack = page.locator('settings-detail-view .settings-detail__subpage ui-modal .ui-modal__back')
      if (await subBack.isVisible().catch(() => false)) {
        await subBack.click()
        await expect(subBack).toHaveCount(0)
      }
      const backBtn = page.locator('[data-action="mobile-back"]')
      if (await backBtn.isVisible()) await backBtn.click()
    }
    const item = page.locator(`[data-settings-section="${section}"]`)
    await expect(item).toBeVisible()
    await item.click()
  }

  await page.addInitScript(() => {
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON()
      expect(body.encrypted_display).toBeTruthy()
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'user-test',
          encrypted_display: body.encrypted_display,
          profile: body.profile ?? null,
          avatar_file_id: null
        })
      })
      return
    }
    await route.continue()
  })
  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  if (!isMobile) {
    await expect(page.locator('settings-nav-list')).toBeVisible()
    await expect(page.locator('settings-nav-list .settings-nav__group')).toHaveText([
      'Account',
      'Preferences',
      'System'
    ])
    await expect(page.locator('settings-nav-list .settings-nav__divider')).toHaveCount(1)
    await expect(page.locator('settings-nav-list ui-list-item[active="true"]')).toHaveCount(1)
    await expect(page.locator('[data-settings-section="account"] ui-list-item')).toHaveAttribute('active', 'true')
    await expect(page.locator('[data-settings-section="account"] ui-list-item .ui-list-item')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-settings-section="account"]')).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('[data-settings-section="appearance"] ui-list-item')).toHaveAttribute('active', 'false')
  }
  await expect(page.locator('settings-detail-view')).toBeVisible()

  // Edit profile slides in as a settings subpage, not a dialog overlay.
  await page.locator('[data-action="edit-display-name"]').click()
  const profileSubpage = page.getByRole('region', { name: 'Profile' })
  await expect(profileSubpage).toBeVisible()
  await expect(page.locator('profile-edit-view ui-modal[role="dialog"]')).toHaveCount(0)
  await expect(profileSubpage).toHaveAttribute('data-presentation', 'subpage')
  await expect(profileSubpage.locator('.ui-modal__back')).toBeVisible()
  await expect(profileSubpage.locator('.ui-modal__back ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
  const nestedPadding = await profileSubpage.evaluate((el) => {
    const css = getComputedStyle(el)
    return { top: parseFloat(css.paddingTop), left: parseFloat(css.paddingLeft), right: parseFloat(css.paddingRight) }
  })
  expect(nestedPadding.top).toBeGreaterThanOrEqual(16)
  expect(nestedPadding.left).toBeGreaterThanOrEqual(16)
  expect(nestedPadding.right).toBeGreaterThanOrEqual(16)
  const nestedTitle = await profileSubpage.locator('.ui-modal__title').boundingBox()
  expect(nestedTitle.x).toBeGreaterThanOrEqual(8)
  expect(nestedTitle.y).toBeGreaterThanOrEqual(8)
  await page.locator('profile-edit-view form input').fill('Alice Rivera')
  await page.locator('profile-edit-view [data-modal-confirm]').click()
  await expect(profileSubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)
  await expect(page.locator('[data-profile-name="true"]')).toContainText('Alice Rivera')

  // Switch to Appearance and toggle theme (writes app:theme)
  await goSection('appearance')
  if (!isMobile) {
    await expect(page.locator('settings-nav-list ui-list-item[active="true"]')).toHaveCount(1)
    await expect(page.locator('[data-settings-section="appearance"] ui-list-item')).toHaveAttribute('active', 'true')
    await expect(page.locator('[data-settings-section="appearance"]')).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('[data-settings-section="account"] ui-list-item')).toHaveAttribute('active', 'false')
    await expect(page.locator('[data-settings-section="account"]')).not.toHaveAttribute('aria-current', 'page')
  }
  await page.locator('select[data-setting-key="theme"]').selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

  // Media & Storage keeps the transcode quality across section switches
  // (the mobile list/detail drill-in is covered by the other sections).
  if (!isMobile) {
    // Persistence itself is covered by the live E2E reload test.
    await goSection('media')
    await expect(page.locator('settings-nav-list ui-list-item[active="true"]')).toHaveCount(1)
    await expect(page.locator('[data-settings-section="media"] ui-list-item')).toHaveAttribute('active', 'true')
    await expect(page.locator('[data-settings-section="appearance"] ui-list-item')).toHaveAttribute('active', 'false')
    await expect(page.locator('[data-settings-section="media"]')).toHaveAttribute('aria-current', 'page')
    await page.locator('select[data-setting-key="transcodeQuality"]').selectOption('small')
    await expect(page.locator('select[data-setting-key="transcodeQuality"]')).toHaveValue('small')
    // Global auto-download defaults feed the per-room toggles.
    await page.locator('[data-setting-key="autoDownloadPhotos"]').click()
    await expect(page.locator('[data-setting-key="autoDownloadPhotos"] [role="switch"]')).toHaveAttribute('aria-checked', 'true')
    // Turning metadata stripping off shows the privacy warning.
    const stripWarning = page.locator('settings-detail-view .c-callout--warning')
    await expect(stripWarning).toBeHidden()
    await page.locator('[data-setting-key="stripMetadata"]').click()
    await expect(stripWarning).toBeVisible()
    await page.locator('[data-setting-key="stripMetadata"]').click()
    await expect(stripWarning).toBeHidden()
    // Local footprint summary and the decrypted-blob cache action.
    await expect(page.locator('[data-media-usage]')).toContainText('Database')
    await page.locator('[data-action="clear-media-cache"]').click()
    await expect(page.locator('[data-clear-status]')).toContainText('Cleared')

    await goSection('calls')
    await page.locator('select[data-setting-key="defaultCallMode"]').selectOption('video')
    await page.locator('[data-setting-key="ringtoneEnabled"]').click()
    await expect(page.locator('select[data-setting-key="defaultCallMode"]')).toHaveValue('video')
    await expect(page.locator('[data-setting-key="ringtoneEnabled"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')

    await goSection('read-aloud')
    await page.locator('select[data-setting-key="speechRate"]').selectOption('1.25')
    await expect(page.locator('select[data-setting-key="speechRate"]')).toHaveValue('1.25')

    await goSection('transcription')
    await page.locator('[data-setting-key="autoTranscribeVoice"]').click()
    await page.locator('select[data-setting-key="transcriptionLanguage"]').selectOption('fr')
    await expect(page.locator('[data-setting-key="autoTranscribeVoice"] [role="switch"]')).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('select[data-setting-key="transcriptionLanguage"]')).toHaveValue('fr')
    await expect(page.locator('select[data-setting-key="transcriptionMode"]')).toHaveCount(0)
    await expect(page.locator('select[data-setting-key="transcriptionMultilingualModel"]')).toHaveCount(0)

    // Blocked users: the shared empty state, then add and remove a block.
    await goSection('privacy')
    await page.locator('[data-action="open-blocked"]').click()
    const blockedSubpage = page.getByRole('region', { name: 'Blocked users' })
    await expect(blockedSubpage).toBeVisible()
    await expect(blockedSubpage.locator('util-empty-state')).toContainText('No blocked users')
    await blockedSubpage.locator('input[name="blockUser"]').fill('u-blocked')
    await blockedSubpage.locator('button[type="submit"]').click()
    const unblock = blockedSubpage.locator('[data-unblock-id="u-blocked"]')
    await expect(unblock).toBeVisible()
    await unblock.click()
    await expect(blockedSubpage.locator('util-empty-state')).toBeVisible()
    await blockedSubpage.getByRole('button', { name: 'Back' }).click()
    await expect(blockedSubpage).toHaveCount(0)
    await expect(page).toHaveURL(/id=privacy/)

    // Biometric unlock is managed here; headless Chromium has no platform
    // authenticator, so the action stays hidden and the status explains it.
    await expect(page.locator('[data-biometric-status]')).toHaveText('Not available on this device')
    await expect(page.locator('[data-action="toggle-biometrics"]')).toBeHidden()
  }

  // Locale switching is shared through the isomorphic context: the nav relabels live.
  if (!isMobile) {
    await goSection('appearance')
    await page.locator('select[data-setting-key="locale"]').selectOption('fr')
    await expect(page.locator('settings-nav-list')).toContainText('Compte')
    await expect(page.locator('settings-nav-list .settings-nav__group')).toHaveText([
      'Compte',
      'Préférences',
      'Système'
    ])
    await expect(page.locator('settings-nav-list ui-list-item[active="true"]')).toHaveCount(1)
    await expect(page.locator('[data-settings-section="appearance"] ui-list-item')).toHaveAttribute('active', 'true')
    // Surfaces opened after the switch use the French catalog too.
    await goSection('account')
    await page.locator('[data-action="open-devices"]').click()
    const devicesSubpage = page.locator('settings-devices-modal ui-modal[presentation="subpage"]')
    await expect(devicesSubpage).toBeVisible()
    await expect(page.locator('settings-devices-modal ui-modal[role="dialog"]')).toHaveCount(0)
    await expect(devicesSubpage).toContainText('appareil(s) actif(s)')
    await devicesSubpage.getByRole('button', { name: 'Retour' }).click()
    await expect(devicesSubpage).toHaveCount(0)
    await expect(page).toHaveURL(/id=account/)
    await goSection('appearance')
    await page.locator('select[data-setting-key="locale"]').selectOption('en')
    await expect(page.locator('settings-nav-list')).toContainText('Account')
    await expect(page.locator('settings-nav-list .settings-nav__group')).toHaveText([
      'Account',
      'Preferences',
      'System'
    ])

    // Compact mode tightens the chat list rows (SPA navigation keeps the
    // in-memory preference; a reload would drop it without a session).
    await page.locator('[data-setting-key="compactMode"]').click()
    await page.locator('[data-rail-id="core.chat"]').click()
    await page.locator('[data-action="create-room"]').click()
    await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
    await page.locator('chat-room-create ui-input[data-room-name] input').fill('Compact Room')
    await page.locator('chat-room-create [data-modal-confirm]').click()
    await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('chat-room-list ui-list-item').first()).toHaveAttribute('density', 'compact')
    await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  }

  // Switch to Server / Instance and open the pushed server picker.
  await goSection('instance')
  await page.locator('[data-action="switch-instance"]').click()
  const instancePage = page.getByRole('region', { name: 'Server / Instance' })
  await expect(instancePage).toBeVisible()
  await expect(page.locator('instance-select-modal ui-modal [role="dialog"]')).toHaveCount(0)
  await instancePage.getByRole('button', { name: 'Back' }).click()
  await expect(instancePage).toHaveCount(0)
  await expect(page).toHaveURL(/id=instance/)

  // Switch to Extensions and open core.links declarative settings section
  await goSection('extensions')
  await expect(page.locator('[data-ext-stat="installed"]')).toHaveText('9')
  await expect(page.locator('[data-ext-stat="sessions"]')).toHaveText('1')
  await expect(page.locator('[data-ext-stat="commands"]')).toHaveText('2')

  await page.locator('[data-ext-settings-id="core.links"]').click()
  await expect(page.locator('extension-settings-section')).toBeVisible()
  await expect(page.locator('[data-setting-key="showPreviews"]')).toBeVisible()

  // Plain sign-out returns to the auth gate.
  await goSection('sign-out')
  await page.locator('[data-action="sign-out"]').click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
})

test('unified nested menus use full-row routes, swipe back, and dirty guards @settings @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()

  // Navigation rows are one full-width button with the chevron inside.
  const devicesRow = page.locator('[data-action="open-devices"]')
  expect(await devicesRow.evaluate((el) => el.tagName)).toBe('BUTTON')
  await expect(devicesRow.locator('button')).toHaveCount(0)
  await devicesRow.click()
  const devicesRegion = page.getByRole('region', { name: 'Linked devices' })
  await expect(devicesRegion).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Linked devices' })).toHaveCount(0)
  await expect(page).toHaveURL(/id=devices/)
  await swipeBackOn(page.locator('settings-devices-modal ui-modal[presentation="subpage"] .ui-modal'))
  await expect(devicesRegion).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)
  await expect(devicesRow).toBeFocused()

  // Dirty forms ask before discarding, and Keep editing preserves the input.
  await page.locator('[data-action="open-password"]').click()
  const passwordRegion = page.getByRole('region', { name: 'Change password' })
  await expect(passwordRegion).toBeVisible()
  await page.locator('input[name="newPassword"]').fill('secret-123456')
  await passwordRegion.getByRole('button', { name: 'Back' }).click()
  const discard = page.getByRole('alertdialog', { name: 'Discard changes?' })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Keep editing' }).click()
  await expect(passwordRegion).toBeVisible()
  await expect(page.locator('input[name="newPassword"]')).toHaveValue('secret-123456')
  await passwordRegion.getByRole('button', { name: 'Back' }).click()
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Discard' }).click()
  await expect(passwordRegion).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)

  // Room settings categories are pushed pages with URL/history and no nested menu modal.
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Nested Menu Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  // The root menu is grouped from everyday chat preferences through people,
  // room management, and danger; it must never overflow horizontally.
  const visibleRows = await dialog.locator('.room-settings__menu .c-list-btn:visible').evaluateAll((buttons) =>
    buttons.map((button) => button.textContent.replace(/\s+/g, ' ').trim().replace(/ ›$/, ''))
  )
  for (const [before, after] of [
    ['Customize chat', 'Notifications'],
    ['Notifications', 'Privacy'],
    ['Privacy', 'Media & storage'],
    ['Media & storage', 'Members'],
    ['Members', 'Invite links'],
    ['Invite links', 'Nicknames'],
    ['Nicknames', 'Retention & limits'],
    ['Retention & limits', 'Moderation'],
    ['Moderation', 'Danger zone']
  ]) {
    expect(visibleRows.indexOf(before)).toBeGreaterThanOrEqual(0)
    expect(visibleRows.indexOf(before)).toBeLessThan(visibleRows.indexOf(after))
  }
  await expect(dialog.locator('.room-settings__menu-group:visible')).toHaveText(['Chat', 'People', 'Room management'])
  const overflow = await page.locator('chat-room-settings-modal .ui-modal__content').first().evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    overflowX: getComputedStyle(el).overflowX
  }))
  expect(['hidden', 'clip']).toContain(overflow.overflowX)
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1)
  const menuOverflow = await dialog.locator('.room-settings__menu').evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth
  }))
  expect(menuOverflow.scrollWidth).toBeLessThanOrEqual(menuOverflow.clientWidth + 1)
  const notificationsRow = dialog.locator('[data-room-page="notifications"]')
  expect(await notificationsRow.evaluate((el) => el.tagName)).toBe('BUTTON')
  await expect(notificationsRow.locator('button')).toHaveCount(0)
  await notificationsRow.click()
  const notificationsRegion = page.getByRole('region', { name: 'Notifications' })
  await expect(notificationsRegion).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toHaveCount(0)
  await expect.poll(() => new URL(page.url()).searchParams.get('roomSub')).toBe('notifications')

  await swipeBackOn(page.locator('chat-room-settings-modal .room-subpage-layer ui-modal[presentation="subpage"] .ui-modal'))
  await expect(notificationsRegion).toHaveCount(0)
  await expect.poll(() => new URL(page.url()).searchParams.get('roomSub')).toBe(null)
  await expect(dialog).toBeVisible()
  await expect(notificationsRow).toBeFocused()

  // Swiping the root menu never exits the surface.
  await swipeBackOn(dialog)
  await expect(dialog).toBeVisible()
})

test('compact section pages swipe back to their parent list @settings @responsive', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'compact surface only')
  await openApp(page, '/app/?rail=core.settings&list=settings')
  await expect(page.locator('settings-nav-list')).toBeVisible()
  await page.locator('[data-settings-section="account"]').click()
  await expect(page.locator('settings-detail-view')).toBeVisible()
  await expect.poll(() => new URL(page.url()).searchParams.get('id')).toBe('account')
  await swipeBackOn(page.locator('.surface-host__detail'))
  await expect.poll(() => new URL(page.url()).searchParams.get('id')).toBe(null)
  await expect(page.locator('settings-nav-list')).toBeVisible()
  await expect(page.locator('settings-detail-view')).toBeHidden()
})

test('persistent hangouts create, expand, minimize and leave from the room strip @sessions @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/')
  await createRoom(page, 'Lounge')

  // 1. No sessions yet: passive strip is hidden; open Sessions sheet via header headphones button
  await expect(page.locator('hangouts-strip-banner .session-banner')).toBeHidden()
  await page.locator('[data-action="open-sessions"]').click()
  await expect(page.locator('hangouts-list-view')).toBeVisible()
  await page.locator('hangouts-list-view [data-action="create-hangout"]').click()

  await expect(page.locator('hangouts-create-modal ui-modal [role="dialog"]')).toBeVisible()
  await expect(page.locator('hangouts-create-modal .session-disclosure__summary')).toHaveText('How this works')
  await page.locator('hangouts-create-modal input[name="name"]').fill('Team Standup')
  await page.locator('hangouts-create-modal [data-modal-confirm]').click()

  // Active teal in-session bar appears below the room header with controls + confidentiality disclosure
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()
  await expect(page.locator('hangouts-strip-banner .c-session-bar__name')).toHaveText('Team Standup')
  await page.locator('hangouts-strip-banner [data-action="session-disclosure"]').click()
  await expect(page.locator('hangouts-strip-banner .session-disclosure-text')).toBeVisible()

  // Expand to dark full-screen session view, toggle layout, minimize back to bar, then leave
  await page.locator('hangouts-strip-banner [data-action="expand-session"]').click()
  await expect(page.locator('hangouts-full-view [data-hangout-title="true"]')).toHaveText('Team Standup')
  await page.locator('hangouts-full-view [data-action="minimize-session"]').click()
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()

  // Leaving removes occupancy while keeping the persistent space in the passive strip
  await page.locator('hangouts-strip-banner [data-action="leave-hangout"]').click()
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeHidden()
  await expect(page.locator('hangouts-strip-banner .session-strip')).toBeVisible()
  await expect(page.locator('hangouts-strip-banner .session-strip')).toContainText('Team Standup')

})

test('expanded hangout is an immersive call-style stage and its creator can close it @sessions @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/')
  await createRoom(page, 'Stage Room')
  await page.locator('[data-action="open-sessions"]').click()
  await expect(page.locator('hangouts-list-view')).toBeVisible()
  await page.locator('hangouts-list-view [data-action="create-hangout"]').click()
  await expect(page.locator('hangouts-create-modal ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('hangouts-create-modal input[name="name"]').fill('Stage Session')
  await page.locator('hangouts-create-modal [data-modal-confirm]').click()
  await page.locator('hangouts-strip-banner [data-action="expand-session"]').click()

  const full = page.locator('hangouts-full-view')
  await expect(full).toBeVisible()
  await expect(full.locator('[data-hangout-title="true"]')).toHaveText('Stage Session')
  const dialog = full.locator('session-full')
  await expect(dialog).toHaveAttribute('role', 'dialog')
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  await expect.poll(() => full.locator('.session-full').evaluate((el) => getComputedStyle(el).colorScheme)).toBe('dark')
  await expect.poll(() => full.locator('.session-full').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(17, 17, 17)')

  const geometry = await page.evaluate(() => {
    const rect = (el) => {
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
    }
    const detail = document.querySelector('.surface-host__detail')
    const card = document.querySelector('hangouts-full-view .session-full')
    const stage = document.querySelector('hangouts-full-view .session-full__stage')
    const tile = document.querySelector('hangouts-full-view .session-full__tile')
    const overlay = tile?.querySelector('.participant__overlay')
    const avatar = tile?.querySelector('.participant__avatar')
    const compact = matchMedia('(max-width: 767px), (max-width: 1023px) and (orientation: portrait)').matches
    return {
      compact,
      viewport: { width: innerWidth, height: innerHeight },
      detail: rect(detail),
      detailPosition: getComputedStyle(detail).position,
      detailRadius: getComputedStyle(card).borderRadius,
      card: rect(card),
      tile: tile ? { ...rect(tile), radius: getComputedStyle(tile).borderRadius } : null,
      stageWidth: Math.round(stage.getBoundingClientRect().width),
      overlayHeight: overlay ? Math.round(overlay.getBoundingClientRect().height) : 0,
      avatarVisible: Boolean(avatar && avatar.getBoundingClientRect().height > 0),
      topElementInDetail: Boolean(document.elementFromPoint(8, 8)?.closest('.surface-host__detail'))
    }
  })
  expect(geometry.detailPosition).toBe('fixed')
  expect(geometry.detail).toEqual({ x: 0, y: 0, ...geometry.viewport })
  expect(geometry.topElementInDetail).toBe(true)
  if (geometry.compact) {
    expect(geometry.card).toEqual({ x: 0, y: 0, ...geometry.viewport })
    expect(geometry.detailRadius).toBe('0px')
  } else {
    expect(geometry.card.width).toBeLessThanOrEqual(1120)
    expect(geometry.card.width).toBeLessThan(geometry.viewport.width)
    expect(geometry.card.height).toBeLessThan(geometry.viewport.height)
    expect(Math.abs((geometry.card.x + geometry.card.width / 2) - geometry.viewport.width / 2)).toBeLessThanOrEqual(1)
    expect(Math.abs((geometry.card.y + geometry.card.height / 2) - geometry.viewport.height / 2)).toBeLessThanOrEqual(1)
    expect(geometry.card.width).toBeGreaterThan(900)
  }
  expect(geometry.tile).toBeTruthy()
  const stageNarrow = geometry.stageWidth < 600
  expect(geometry.tile.width / geometry.tile.height).toBeCloseTo(stageNarrow ? 4 / 3 : 16 / 9, 1)
  expect(geometry.tile.width).toBeLessThanOrEqual(geometry.stageWidth + 1)
  expect(geometry.tile.radius).toBe('12px')
  expect(geometry.overlayHeight).toBeGreaterThanOrEqual(20)
  expect(geometry.overlayHeight).toBeLessThanOrEqual(28)
  expect(geometry.avatarVisible).toBe(true)

  // The creator/admin close action is available in the full view, confirms,
  // and returns to the room after deleting the persistent session.
  const closeBtn = full.locator('[data-action="delete-session"]')
  await expect(closeBtn).toBeVisible()
  await closeBtn.click()
  const closeModal = page.locator('hangouts-close-modal')
  await expect(closeModal.locator('ui-modal [role="dialog"]')).toBeVisible()
  await expect(closeModal).toContainText('Close session?')
  await expect(closeModal).toContainText('Stage Session')
  await closeModal.getByRole('button', { name: 'Cancel' }).click()
  await expect(closeModal).toHaveCount(0)
  await expect(full).toBeVisible()

  await closeBtn.click()
  await expect(closeModal.locator('ui-modal [role="dialog"]')).toBeVisible()
  await closeModal.locator('[data-modal-confirm]').click()
  await expect(closeModal).toHaveCount(0)
  await expect(page).toHaveURL(/detail=chat/)
  await expect(full).toHaveCount(0)
  await page.locator('[data-action="open-sessions"]').click()
  const sessionsCreate = page.locator('hangouts-list-view [data-action="create-hangout"]')
  await expect(sessionsCreate).toHaveClass(/c-btn--primary/)
  await expect(sessionsCreate).toContainText('New session')
  await expect(sessionsCreate.locator('ui-icon')).toHaveAttribute('name', 'headphones-round')
  await expect(sessionsCreate.locator('ui-icon')).toHaveAttribute('size', 'sm')
  const sessionsEmpty = page.locator('hangouts-list-view util-empty-state')
  await expect(sessionsEmpty).toContainText('No sessions yet')
  await expect(sessionsEmpty.locator('ui-icon')).toHaveAttribute('name', 'headphones-round')
  const sessionsIcon = await sessionsEmpty.locator('ui-icon .ui-icon').boundingBox()
  expect(Math.round(sessionsIcon?.width ?? 0)).toBe(48)
})

test('session list lets an authorized admin close a hangout for everyone @sessions @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/')
  await createRoom(page, 'List Room')
  await page.locator('[data-action="open-sessions"]').click()
  await page.locator('hangouts-list-view [data-action="create-hangout"]').click()
  await expect(page.locator('hangouts-create-modal ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('hangouts-create-modal input[name="name"]').fill('List Session')
  await page.locator('hangouts-create-modal [data-modal-confirm]').click()
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()
  await page.locator('hangouts-strip-banner [data-action="leave-hangout"]').click()
  await expect(page.locator('hangouts-strip-banner .session-strip')).toBeVisible()

  await page.locator('[data-action="open-sessions"]').click()
  await expect(page.locator('hangouts-list-view')).toContainText('List Session')
  const closeBtn = page.locator('hangouts-list-view [data-action="delete-session"]').first()
  await expect(closeBtn).toBeVisible()
  await closeBtn.click()
  const closeModal = page.locator('hangouts-close-modal')
  await expect(closeModal.locator('ui-modal [role="dialog"]')).toBeVisible()
  await expect(closeModal).toContainText('List Session')
  await closeModal.locator('[data-modal-confirm]').click()
  await expect(closeModal).toHaveCount(0)
  await expect(page).toHaveURL(/overlay=hangouts-sheet/)
  await expect(page.locator('hangouts-list-view')).toContainText('No sessions yet')
  await expect(page.locator('hangouts-strip-banner .session-strip')).toHaveCount(0)
})

test('a failed call start keeps the pre-call modal open with a friendly error @calls @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  let joinAttempts = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => {
    joinAttempts += 1
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'internal server error' })
    })
  })
  await createRoom(page, 'Failed Call Room')

  if (!isMobile) {
    await page.locator('[data-action="room-voice-call"]').click()
  } else {
    await clickRail(page, 'core.calls', isMobile)
    await expect(page.locator('calls-history-view')).toBeVisible()
    await page.locator('[data-action="start-call"]').click()
  }
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-modal-confirm]').click()
  await expect.poll(() => joinAttempts).toBeGreaterThan(0)
  const error = dialog.locator('.ui-modal__error')
  await expect(error).toBeVisible()
  await expect(error).toContainText("Couldn't start the call")
  await expect(dialog.locator('[data-modal-confirm]')).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('calls panel lists conversations as selectable rows and calls the chosen one @calls @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  const joinUrls = []
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => {
    joinUrls.push(route.request().url())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ call_id: 'call-picker', participants: [] })
    })
  })
  await createRoom(page, 'Lounge')
  await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    await ctx.chat.createRoom('Alpha Room')
    await ctx.chat.createRoom('Beta Room')
  })
  await clickRail(page, 'core.calls', isMobile)
  await page.locator('[data-action="start-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('input[name="room"]')).toHaveCount(0)
  await expect(dialog.locator('select')).toHaveCount(0)
  const rows = dialog.locator('.precall-target-row')
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({ hasText: 'Alpha Room' })).toBeVisible()
  await expect(rows.filter({ hasText: 'Beta Room' })).toBeVisible()
  await expect(dialog.locator('.precall-target-row[data-selected="true"]')).toHaveCount(1)
  const alpha = rows.filter({ hasText: 'Alpha Room' })
  const alphaId = await alpha.getAttribute('data-room-id')
  await expect(alpha.locator('.precall-target-row__avatar')).toBeVisible()
  await expect(alpha.locator('.precall-target-row__check')).toBeAttached()
  await alpha.click()
  await expect(alpha).toHaveAttribute('data-selected', 'true')
  await expect(alpha).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.locator('[data-modal-confirm]')).toBeEnabled()
  await dialog.locator('[data-modal-confirm]').click()
  await expect.poll(() => joinUrls.length).toBeGreaterThan(0)
  expect(joinUrls[0]).toContain(`/api/v1/rooms/${alphaId}/calls/`)
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await page.locator('[data-action="end-call"]').click()
})

test('new calls add people, clear on back, and start in the created conversation @calls @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.addInitScript(() => {
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-self' })
  }))
  await openApp(page, '/app/')
  await createRoom(page, 'Existing Room')
  const lookupToken = 'a'.repeat(86)
  const joinUrls = []
  await page.route(/\/api\/v1\/users\/lookup$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ user_id: 'user-new-1' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'room-new-call' })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-new-call$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '{}'
  }))
  await page.route(/\/api\/v1\/rooms\/room-new-call\/members$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '{}'
  }))
  await page.route(/\/api\/v1\/rooms\/room-new-call\/pending-adds$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ pending_adds: [] })
  }))
  await page.route(/\/api\/v1\/rooms\/room-new-call\/calls\/[^/]+\/join$/, (route) => {
    joinUrls.push(route.request().url())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ call_id: 'call-new', participants: [] })
    })
  })
  await clickRail(page, 'core.calls', isMobile)
  await page.locator('[data-action="start-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-action="precall-new-call"]').click()
  const personInput = dialog.locator('input[name="call-person"]')
  const addPerson = dialog.locator('[data-action="precall-add-person"]')
  await expect(personInput).toBeVisible()
  await expect(dialog.locator('[data-modal-confirm]')).toBeDisabled()
  await personInput.fill(lookupToken)
  await expect(addPerson).toBeEnabled()
  await addPerson.click()
  await expect(dialog.locator('ui-chip')).toContainText(lookupToken)
  await expect(dialog.locator('[data-modal-confirm]')).toBeEnabled()

  // Going back clears the selected people.
  await dialog.locator('[data-action="precall-new-call-back"]').click()
  await expect(dialog.locator('.precall-target-row')).toBeVisible()
  await dialog.locator('[data-action="precall-new-call"]').click()
  await expect(dialog.locator('ui-chip')).toHaveCount(0)
  await expect(personInput).toHaveValue('')

  await personInput.fill(lookupToken)
  await addPerson.click()
  await expect(dialog.locator('ui-chip')).toContainText(lookupToken)
  await dialog.locator('[data-modal-confirm]').click()
  await expect.poll(() => joinUrls.length).toBeGreaterThan(0)
  expect(joinUrls[0]).toContain('/api/v1/rooms/room-new-call/calls/')
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  const hasCreatedRoom = await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const rooms = await ctx.chat.listRooms()
    return rooms.some((room) => room.id === 'room-new-call')
  })
  expect(hasCreatedRoom).toBe(true)
  await page.locator('[data-action="end-call"]').click()
})

test('a new call reuses an existing 1:1 conversation instead of creating another @calls', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  const roomId = await page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const room = await ctx.chat.createRoom('Existing Direct')
    await ctx.chat.updateRoomMetadata(room.id, { name: 'Existing Direct', direct: true })
    return room.id
  })
  let roomCreates = 0
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() === 'POST') roomCreates += 1
    return route.continue()
  })
  const membersPattern = new RegExp(`/api/v1/rooms/${roomId}/members(\\?.*)?$`)
  await page.route(membersPattern, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      members: [
        { user_id: 'user-test', role: 'owner' },
        { user_id: 'user-peer', role: 'member' }
      ],
      next_cursor: null
    })
  }))
  await page.route(/\/api\/v1\/users\/lookup$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ user_id: 'user-peer' })
  }))
  const joinUrls = []
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => {
    joinUrls.push(route.request().url())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ call_id: 'call-reuse', participants: [] })
    })
  })
  await clickRail(page, 'core.calls', false)
  await page.locator('[data-action="start-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-action="precall-new-call"]').click()
  await dialog.locator('input[name="call-person"]').fill('a'.repeat(86))
  await dialog.locator('[data-action="precall-add-person"]').click()
  await expect(dialog.locator('ui-chip')).toHaveCount(1)
  await dialog.locator('[data-modal-confirm]').click()
  await expect.poll(() => joinUrls.length).toBeGreaterThan(0)
  expect(joinUrls[0]).toContain(`/api/v1/rooms/${roomId}/calls/`)
  expect(roomCreates).toBe(0)
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await page.locator('[data-action="end-call"]').click()
})

test('a call with no conversations opens the add-people step directly @calls @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  await clickRail(page, 'core.calls', isMobile)
  await page.locator('[data-action="start-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('input[name="call-person"]')).toBeVisible()
  await expect(dialog.locator('.precall-target-row')).toHaveCount(0)
  await expect(dialog.locator('[data-action="precall-new-call-back"]')).toBeHidden()
  await expect(dialog.locator('[data-modal-confirm]')).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('an incoming call modal closes when the caller cancels @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  const incoming = page.evaluate(async () => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const call = ctx.call.receiveIncoming({
      callId: 'call-cancelled',
      roomId: 'room-1',
      roomName: 'Lounge',
      callerName: 'Alice',
      mode: 'voice'
    })
    return call
  })
  await incoming
  await expect(page.locator('calls-incoming')).toBeVisible()
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    ctx.call.declineIncoming()
  })
  await expect(page.locator('calls-incoming')).toHaveCount(0)
})

test('calls run from the room header through the in-call controls, a draggable PiP and the history @calls @responsive', async ({ page }, testInfo) => {
  test.slow()
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  // A session token makes the call plugin require a successful server join.
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-test', participants: [] })
  }))
  await createRoom(page, 'Lounge')

  // 2. Start a call from chat headerActions (or Calls panel), verify pre-call toggles, dark in-call stage, PiP minimize/expand, and history
  if (!isMobile) {
    await page.locator('[data-action="room-voice-call"]').click()
  } else {
    await clickRail(page, 'core.calls', isMobile)
    await expect(page.locator('calls-history-view')).toBeVisible()
    await page.locator('[data-action="start-call"]').click()
  }
  const preCallDialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(preCallDialog).toBeVisible()
  const preCallPadding = await preCallDialog.evaluate((el) => {
    const css = getComputedStyle(el)
    return { top: parseFloat(css.paddingTop), left: parseFloat(css.paddingLeft), right: parseFloat(css.paddingRight) }
  })
  expect(preCallPadding.top).toBeGreaterThanOrEqual(16)
  expect(preCallPadding.left).toBeGreaterThanOrEqual(16)
  expect(preCallPadding.right).toBeGreaterThanOrEqual(16)
  const preCallTitle = await preCallDialog.locator('.ui-modal__title').boundingBox()
  expect(preCallTitle.x).toBeGreaterThanOrEqual(8)
  expect(preCallTitle.y).toBeGreaterThanOrEqual(8)
  const targetRow = preCallDialog.locator('.precall-target-row', { hasText: 'Lounge' })
  await expect(targetRow).toBeVisible()
  await expect(targetRow).toHaveAttribute('data-selected', 'true')
  await expect(page.locator('.precall-control__label', { hasText: 'Mic' })).toBeVisible()
  await expect(page.locator('.precall-control__label', { hasText: 'Camera' })).toBeVisible()
  if (isMobile) {
    await expect(page.locator('.precall-control__label', { hasText: 'Speaker' })).toBeVisible()
  } else {
    // Desktop and tablet keep the system output and hide the speaker toggle.
    await expect(page.locator('.precall-control__label', { hasText: 'Speaker' })).toBeHidden()
    await expect(page.locator('[data-action="precall-speaker"]')).toBeHidden()
  }
  await expect(page.locator('[data-action="precall-mic"]')).toBeVisible()
  const micSize = await page.locator('[data-action="precall-mic"]').boundingBox()
  expect(micSize.width).toBeGreaterThanOrEqual(56)
  expect(micSize.height).toBeGreaterThanOrEqual(56)
  // The nested ui-icon inside the shared surface must actually render and
  // fill its viewport (the glyph used to sit at the top of the button).
  await expect(page.locator('[data-action="precall-mic"] ui-icon svg > *').first()).toBeVisible()
  const iconBox = await page.locator('[data-action="precall-mic"] ui-icon > svg').evaluate((outer) => {
    const inner = outer.querySelector('svg')
    const outerBox = outer.getBoundingClientRect()
    const innerBox = inner.getBoundingClientRect()
    return { outerH: outerBox.height, innerH: innerBox.height, offsetTop: innerBox.top - outerBox.top }
  })
  // Line-duotone glyphs carry a small optical inset inside the 24px viewBox.
  expect(iconBox.innerH).toBeGreaterThan(iconBox.outerH * 0.75)
  expect(Math.abs(iconBox.offsetTop - (iconBox.outerH - iconBox.innerH) / 2)).toBeLessThanOrEqual(1)
  await expect(page.locator('[data-action="precall-camera"]')).toBeVisible()
  if (isMobile) await expect(page.locator('[data-action="precall-speaker"]')).toBeVisible()
  await targetRow.click()
  await preCallDialog.locator('[data-modal-confirm]').click()

  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await expect(page.locator('calls-in-call-view [data-call-timer="true"]')).toHaveText(/^\d{2}:\d{2}$/)
  await expect.poll(() => page.locator('calls-in-call-view .incall').evaluate((el) => getComputedStyle(el).colorScheme)).toBe('dark')
  const voiceAvatarCenter = await page.evaluate(() => {
    const stage = document.querySelector('calls-in-call-view .calls-media').getBoundingClientRect()
    const avatar = document.querySelector('calls-in-call-view .incall__avatar').getBoundingClientRect()
    return {
      dx: Math.abs((avatar.left + avatar.width / 2) - (stage.left + stage.width / 2)),
      dy: Math.abs((avatar.top + avatar.height / 2) - (stage.top + stage.height / 2))
    }
  })
  expect(voiceAvatarCenter.dx).toBeLessThanOrEqual(2)
  expect(voiceAvatarCenter.dy).toBeLessThanOrEqual(2)
  if (isMobile) {
    // The shell chevron overlays the call top bar; its left content clears it.
    const [topLeftBox, backBox] = await Promise.all([
      page.locator('calls-in-call-view .incall__top-left').boundingBox(),
      page.locator('[data-action="mobile-back"]').boundingBox()
    ])
    expect(topLeftBox.x).toBeGreaterThanOrEqual(backBox.x + backBox.width)
  }
  // Primary controls carry text labels; End lives in its own centered row and
  // the minimize control moved into the call header.
  const visibleLabels = await page.locator('calls-in-call .incall__primary .incall__control:not([hidden]) .incall__ctrl-label').allTextContents()
  expect(visibleLabels).toEqual(isMobile
    ? ['Mute', 'Speaker', 'Camera', 'Settings']
    : ['Mute', 'Camera', 'Settings'])
  await expect(page.locator('calls-in-call .incall__end-row [data-action="end-call"]')).toBeVisible()
  await expect(page.locator('calls-in-call .incall__controls [data-action="minimize-call"]')).toHaveCount(0)
  await expect(page.locator('calls-in-call-view .incall__top [data-action="minimize-call"]')).toBeVisible()
  await expect(page.locator('calls-in-call [data-action="toggle-noise-cancellation"]')).toHaveCount(0)
  await expect(page.locator('calls-in-call [data-action="open-call-apps"]')).toBeHidden()
  await page.locator('[data-action="toggle-mute"]').click()
  await expect(page.locator('[data-call-muted="true"]')).toBeVisible()
  if (isMobile) {
    await expect(page.locator('[data-action="toggle-speaker"]')).toBeVisible()
    await page.locator('[data-action="toggle-speaker"]').click()
  } else {
    await expect(page.locator('[data-action="toggle-speaker"]')).toBeHidden()
  }

  // Minimize to floating PiP, then expand back and end call
  await page.locator('[data-action="minimize-call"]').click()
  await expect(page.locator('calls-pip-banner [data-pip-active="true"] .pip-window')).toBeVisible()
  // The minimized window drags and snaps to the nearest corner.
  const pip = page.locator('calls-pip-banner .pip-window')
  await pip.hover({ position: { x: 20, y: 70 } })
  await page.mouse.down()
  const box = await pip.boundingBox()
  await page.mouse.move(20, box.y + 70, { steps: 6 })
  await page.mouse.up()
  // The drag is applied as a transform and snaps to a corner on release.
  const translateX = Number((await pip.getAttribute('style')).match(/translate\((-?[\d.]+)px/)?.[1])
  expect(translateX).toBeLessThan(0)

  // The top-left handle resizes the window. Drag toward the viewport centre
  // so the pointer stays on screen whatever corner the window snapped to.
  const before = await pip.boundingBox()
  const handle = await pip.locator('.pip-window__resize').boundingBox()
  const viewport = page.viewportSize()
  const dx = handle.x > viewport.width / 2 ? -60 : 60
  const dy = handle.y > viewport.height / 2 ? -30 : 30
  await pip.locator('.pip-window__resize').hover()
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + dx, handle.y + handle.height / 2 + dy, { steps: 6 })
  await page.mouse.up()
  const after = await pip.boundingBox()
  expect(after.width).not.toBe(before.width)
  expect(after.height).not.toBe(before.height)
  await page.locator('[data-action="pip-expand"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()

  await page.locator('[data-action="end-call"]').click()
  if (!isMobile) {
    await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
    // The idle empty state's declarative action opens the pre-call modal.
    const idle = page.locator('calls-in-call-view [data-call-state="idle"]')
    await idle.locator('.util-empty__action').click()
    await expect(page.getByRole('dialog', { name: 'Start a call' })).toBeVisible()
    await page.getByRole('dialog', { name: 'Start a call' }).getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('dialog', { name: 'Start a call' })).toBeHidden()
  } else {
    await expect(page.locator('calls-history-view')).toBeVisible()
  }
})

test('desktop video calls show the pre-call preview and waiting self-view @calls', async ({ page }) => {
  await openApp(page, '/app/')
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-video-preview', participants: [] })
  }))
  await createRoom(page, 'Video Lounge')
  await page.locator('[data-action="room-video-call"]').click()

  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  const preview = dialog.locator('.precall-self__video')
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.evaluate((el) => el.videoWidth)).toBeGreaterThan(0)
  expect(await preview.evaluate((el) => el.srcObject?.getVideoTracks?.().length ?? 0)).toBe(1)
  expect(await preview.evaluate((el) => getComputedStyle(el).transform)).not.toBe('none')
  await expect(dialog.locator('[data-action="precall-speaker"]')).toBeHidden()

  await dialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await expect(page.locator('calls-in-call-view .calls-media[data-call]')).toHaveAttribute('data-call', 'video-1to1')
  const waitingAvatarCenter = await page.evaluate(() => {
    const stage = document.querySelector('calls-in-call-view .calls-media').getBoundingClientRect()
    const avatar = document.querySelector('calls-in-call-view .incall__big[data-waiting="true"] .incall__avatar').getBoundingClientRect()
    return {
      dx: Math.abs((avatar.left + avatar.width / 2) - (stage.left + stage.width / 2)),
      dy: Math.abs((avatar.top + avatar.height / 2) - (stage.top + stage.height / 2))
    }
  })
  expect(waitingAvatarCenter.dx).toBeLessThanOrEqual(2)
  expect(waitingAvatarCenter.dy).toBeLessThanOrEqual(2)
  const selfVideo = page.locator('calls-in-call-view .incall__self video')
  await expect(selfVideo).toBeVisible()
  await expect.poll(() => selfVideo.evaluate((el) => el.videoWidth)).toBeGreaterThan(0)
  await expect(page.locator('calls-in-call-view .incall__self [data-action="flip-camera"]')).toHaveCount(1)
  await expect(page.locator('calls-in-call-view .incall__controls [data-action="flip-camera"]')).toHaveCount(0)

  // Turning the camera off and on while waiting keeps the self-view in sync.
  await page.locator('[data-action="toggle-video"]').click()
  await expect(page.locator('calls-in-call-view .incall__self video')).toHaveCount(0)
  await page.locator('[data-action="toggle-video"]').click()
  await expect(page.locator('calls-in-call-view .incall__self video')).toBeVisible()
  await page.locator('[data-action="end-call"]').click()
})

test('desktop calls route rejected remote audio through the Web Audio fallback @calls', async ({ page }) => {
  await page.addInitScript(() => {
    window.__callAudioSources = 0
    window.__rejectRemotePlay = false
    const Native = window.AudioContext || window.webkitAudioContext
    if (Native) {
      const Wrapped = class extends Native {
        createMediaStreamSource (stream) {
          window.__callAudioSources += 1
          return super.createMediaStreamSource(stream)
        }
      }
      window.AudioContext = Wrapped
      if (window.webkitAudioContext) window.webkitAudioContext = Wrapped
    }
    const originalPlay = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (
        window.__rejectRemotePlay &&
        (this.dataset?.remoteAudio === 'true' || this.classList?.contains('incall__video'))
      ) {
        return Promise.reject(new DOMException('playback blocked', 'NotAllowedError'))
      }
      return originalPlay.apply(this, arguments)
    }
  })
  await openApp(page, '/app/')
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-audio-fallback', participants: [] })
  }))
  await createRoom(page, 'Fallback Room')
  await page.locator('[data-action="room-voice-call"]').click()
  const dialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()

  await page.evaluate(() => { window.__rejectRemotePlay = true })
  const before = await page.evaluate(async () => {
    const view = document.querySelector('calls-in-call-view')
    const call = view._resolvedClientContext.call
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    call.remoteStreams = () => [{ peerKey: 'peer:1', stream }]
    call.toggleMute()
    return window.__callAudioSources
  })
  const remoteAudio = page.locator('calls-in-call-view audio[data-remote-audio="true"]')
  await expect(remoteAudio).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.__callAudioSources)).toBeGreaterThan(before)
  await expect.poll(() => remoteAudio.evaluate((el) => el.muted)).toBe(true)
  await page.locator('[data-action="end-call"]').click()
})

test('core.join deep-link pre-fills invite code and joins room into core.chat @chat', async ({ page }) => {
  await openApp(page, '/app/?rail=core.join&detail=join&id=ATOLL-42')
  await page.route(/\/api\/v1\/invites\/[^/]+$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ room_name: 'Joined: ATOLL-42', member_count: 2 })
  }))
  await page.route('**/api/v1/keypackages/count', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ unconsumed_count: 20 })
  }))
  await page.route('**/api/v1/rooms/join', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ room_id: 'room-joined', name: 'Joined: ATOLL-42' })
  }))
  await page.route('**/api/v1/rooms', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{ id: 'room-joined', name: 'Joined: ATOLL-42', current_user_role: 'member' }])
  }))
  await expect(page.locator('join-room-view')).toBeVisible()
  await expect(page.locator('join-room-view input[type="text"]')).toHaveValue('ATOLL-42')
  await expect(page.locator('[data-join-preview="ready"]')).toBeVisible()

  // QR scanning is optional: without a BarcodeDetector it says so, otherwise
  // it tries the camera. Either way the panel is dismissible.
  await page.locator('[data-action="scan-qr"]').click()
  const scanner = page.locator('join-room-view .join-room__scanner')
  await expect(scanner).toBeVisible()
  await expect(scanner).toHaveAttribute('data-scan-state', /unsupported|starting|scanning|error/)
  await page.locator('[data-action="stop-scan"]').click()
  await expect(scanner).toHaveAttribute('data-scan-state', 'idle')

  await page.getByRole('dialog', { name: 'Join room' }).locator('[data-modal-confirm]').click()

  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.chat')
  await expect(page.locator('chat-room-header h2')).toHaveText('Joined: ATOLL-42')
})

test('non-admin navigation to core.admin is guarded and redirects to core.chat @admin @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.admin&list=admin&detail=admin-section')
  await expect(page.locator('surface-host .surface-host')).toHaveAttribute('data-extension-id', 'core.chat')
  await expect(page.locator('chat-room-list')).toBeAttached()
})

test('admin console renders structured sections with standard components and retries failures @admin', async ({ page }) => {
  let auditFails = true
  const hardMax = {
    file_size_bytes: 104857600,
    room_size: 200,
    rooms_per_user: 100,
    devices_per_user: 20,
    keypackages_per_device: 40,
    message_size_bytes: 32768,
    attachment_retention_days: 365,
    call_max_participants: 20,
    reactions_per_message: 100,
    room_metadata_bytes: 32768,
    edit_window_seconds: 3600
  }
  const invitesState = [
    { id: 'inv-123456789', code: 'ALPHA123', max_uses: 5, current_uses: 2, expires_at: '2030-01-02T12:00:00Z', revoked_at: null, created_at: '2026-01-01T00:00:00Z' }
  ]
  let revokeFails = false
  const revokedIds = []
  await page.addInitScript(() => {
    window.__copiedInvite = null
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => { window.__copiedInvite = text } }
      })
    } catch {}
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-admin', is_owner: true })
  }))
  await page.route('**/api/v1/admin/config', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      moderation_mode: 'discord',
      altcha_enabled: true,
      safety_number_mode: 'block',
      push_enabled: false
    })
  }))
  await page.route('**/api/v1/admin/limits', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      file_size_bytes: 52428800,
      room_size: 100,
      rooms_per_user: 50,
      devices_per_user: 10,
      keypackages_per_device: 20,
      message_size_bytes: 16384,
      attachment_retention_days: 0,
      call_max_participants: 8,
      reactions_per_message: 50,
      room_metadata_bytes: 16384,
      edit_window_seconds: 900,
      server_hard_max: hardMax
    })
  }))
  await page.route(/\/api\/v1\/admin\/invites(?:\/[^/]+)?$/, (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'POST') {
      const created = {
        id: 'inv-new-1',
        code: 'WELCOME-2026',
        max_uses: 1,
        current_uses: 0,
        expires_at: null,
        created_at: '2026-12-26T12:00:00Z'
      }
      invitesState.push(created)
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(created)
      })
    }
    if (request.method() === 'DELETE') {
      const id = decodeURIComponent(url.pathname.split('/').pop() || '')
      if (revokeFails) {
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal' }) })
      }
      revokedIds.push(id)
      const invite = invitesState.find((item) => item.id === id)
      if (invite) invite.revoked_at = '2026-12-26T12:30:00Z'
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        invites: invitesState.filter((invite) => !invite.revoked_at)
      })
    })
  })
  await page.route('**/api/v1/admin/audit', (route) => {
    if (auditFails) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal' }) })
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        entries: [
          {
            id: 'entry-123456789',
            actor_id: 'abcdef1234567890',
            action: 'config.update',
            target_type: 'server_config',
            target_id: 'moderation_mode',
            metadata: { key: 'moderation_mode', value: 'discord' },
            created_at: '2026-12-26T10:00:00Z'
          },
          {
            id: 'entry-987654321',
            actor_id: null,
            action: 'limits.update',
            target_type: 'server_limits',
            target_id: null,
            metadata: null,
            created_at: '2026-12-25T09:00:00Z'
          }
        ],
        next_before: null
      })
    })
  })
  await page.route('**/api/v1/admin/key-transparency', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      enabled: true,
      tree_size: 1234,
      oldest_leaf_added_at: '2026-01-01T00:00:00Z',
      newest_leaf_added_at: '2026-12-26T12:00:00Z'
    })
  }))

  await openApp(page, '/app/')
  const adminRailButton = page.locator('[data-rail-id="core.admin"]')
  await expect(adminRailButton).toBeVisible({ timeout: 15_000 })
  const [navBox, settingsBox, adminBox] = await Promise.all([
    page.locator('rail-host .rail__nav').boundingBox(),
    page.locator('[data-rail-id="core.settings"]').boundingBox(),
    adminRailButton.boundingBox()
  ])
  expect(settingsBox.y).toBeLessThan(adminBox.y)
  expect(Math.abs((adminBox.y + adminBox.height) - (navBox.y + navBox.height))).toBeLessThanOrEqual(2)
  await adminRailButton.click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Instance configuration')
  const config = page.locator('[data-testid="admin-config"]')
  await expect(config).toContainText('Moderation mode')
  await expect(config).toContainText('Discord')
  await expect(config).toContainText('Bot verification')
  await expect(config).toContainText('Enabled')
  await expect(config).toContainText('Safety number checks')
  await expect(config).toContainText('Block')
  await expect(config).toContainText('Push notifications')
  await expect(config).toContainText('Disabled')
  await expect(page.locator('admin-detail pre')).toHaveCount(0)
  await expect(page.locator('admin-detail')).not.toContainText('/api/v1/admin')

  await page.locator('admin-list [data-section="limits"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Limits')
  const limits = page.locator('[data-testid="admin-limits"]')
  await expect(limits).toContainText('Maximum file size')
  await expect(limits).toContainText('50 MB')
  await expect(limits).toContainText('Server max: 100 MB')
  await expect(limits).toContainText('Kept indefinitely')
  await expect(limits).toContainText('15 min')

  await page.locator('admin-list [data-section="invites"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Invites')
  const invites = page.locator('[data-testid="admin-invites"]')
  const existingInvite = invites.locator('[data-invite-id="inv-123456789"]')
  await expect(existingInvite.locator('.invite-code input')).toHaveValue('ALPHA123')
  await expect(existingInvite.locator('.invite-code input')).toHaveJSProperty('readOnly', true)
  await expect(existingInvite).toContainText('2 / 5 uses')
  await expect(existingInvite).toContainText('Active')
  await expect(invites).not.toContainText('Invite inv-1234')
  const existingCopy = existingInvite.locator('.ui-copy-field__button')
  await expect(existingCopy).toHaveAttribute('aria-label', 'Copy invite code')
  await existingCopy.click()
  await expect(existingCopy).toHaveAttribute('aria-label', 'Copied')
  await expect(existingCopy).toHaveAttribute('data-copied', 'true')
  await expect(existingCopy.locator('ui-icon')).toHaveAttribute('name', 'check-circle')
  expect(await page.evaluate(() => window.__copiedInvite)).toBe('ALPHA123')

  await page.locator('[data-action="create-admin-invite"]').click()
  const created = page.locator('[data-testid="admin-created-invite"]')
  await expect(created).toBeVisible()
  await expect(created).toContainText('New invite')
  await expect(created).toContainText('Active')
  const createdInput = created.locator('.invite-code input')
  await expect(createdInput).toHaveValue('WELCOME-2026')
  await createdInput.click()
  await expect.poll(() => createdInput.evaluate((input) => (
    input.selectionStart === 0 && input.selectionEnd === input.value.length
  ))).toBe(true)
  const createdCopy = created.locator('.ui-copy-field__button')
  await expect(createdCopy).toHaveAttribute('aria-label', 'Copy invite code')
  await createdCopy.click()
  await expect(createdCopy).toHaveAttribute('aria-label', 'Copied')
  await expect(createdCopy).toHaveAttribute('data-copied', 'true')
  expect(await page.evaluate(() => window.__copiedInvite)).toBe('WELCOME-2026')

  // Navigating away and back keeps the redeemable code visible in the list.
  await page.locator('admin-list [data-section="config"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Instance configuration')
  await page.locator('admin-list [data-section="invites"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Invites')
  const persisted = page.locator('[data-testid="admin-invites"] [data-invite-id="inv-new-1"]')
  await expect(persisted.locator('.invite-code input')).toHaveValue('WELCOME-2026')

  // Two-step revoke confirmation, failure recovery, and success.
  await persisted.getByRole('button', { name: 'Revoke' }).click()
  await expect(persisted.getByRole('alertdialog')).toContainText('Anyone with this code will no longer be able to register.')
  await persisted.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(persisted.getByRole('alertdialog')).toHaveCount(0)
  await expect(persisted.getByRole('button', { name: 'Revoke' })).toBeVisible()
  revokeFails = true
  await existingInvite.getByRole('button', { name: 'Revoke' }).click()
  await existingInvite.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(existingInvite.getByRole('alert')).toContainText('Could not revoke invite')
  await expect(existingInvite.getByRole('button', { name: 'Revoke' })).toBeVisible()
  revokeFails = false
  await persisted.getByRole('button', { name: 'Revoke' }).click()
  await persisted.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(persisted).toHaveCount(0)
  await expect(page.locator('[data-testid="admin-invites"]')).not.toContainText('WELCOME-2026')
  expect(revokedIds).toContain('inv-new-1')

  await page.locator('admin-list [data-section="audit"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Audit log')
  const errorState = page.locator('admin-detail util-empty-state')
  await expect(errorState).toBeVisible()
  await expect(errorState).toContainText('Couldn’t load this section')
  await expect(errorState).toContainText('Check your connection and try again.')
  await expect(page.locator('admin-detail')).not.toContainText('HTTP 500')
  auditFails = false
  await page.locator('admin-detail util-empty-state button.util-empty__action').click()
  const audit = page.locator('[data-testid="admin-audit"]')
  await expect(audit).toBeVisible()
  await expect(audit).toContainText('Configuration updated')
  await expect(audit).toContainText('By abcdef12')
  await expect(audit).toContainText('Limits updated')
  await expect(audit).toContainText('System')
  await expect(audit).not.toContainText('metadata')

  await page.locator('admin-list [data-section="key-transparency"]').click()
  await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText('Key transparency')
  const kt = page.locator('[data-testid="admin-key-transparency"]')
  await expect(kt).toContainText('Status')
  await expect(kt).toContainText('Enabled')
  await expect(kt).toContainText('Log entries')
  await expect(kt).toContainText('1,234')
  await expect(kt).toContainText('Oldest entry')
  await expect(kt).toContainText('Newest entry')
  await expect(kt.locator('ui-timestamp')).toHaveCount(2)
  await expect(page.locator('admin-detail pre')).toHaveCount(0)
})

test('settings account/security modals operate live @settings @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')

  // 1. Settings Account & Privacy modals
  await clickRail(page, 'core.settings', isMobile)
  if (isMobile) {
    await page.locator('[data-settings-section="account"]').click()
  }
  await page.locator('[data-action="open-devices"]').click()
  const devicesSubpage = page.getByRole('region', { name: 'Linked devices' })
  await expect(devicesSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Linked devices' })).toHaveCount(0)
  await devicesSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(devicesSubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)

  await page.locator('[data-action="open-password"]').click()
  const passwordSubpage = page.getByRole('region', { name: 'Change password' })
  await expect(passwordSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Change password' })).toHaveCount(0)
  await page.locator('input[name="newPassword"]').fill('new-pass-1234')
  await page.locator('input[name="confirmPassword"]').fill('mismatch')
  await page.getByRole('button', { name: 'Update password' }).click()
  await expect(page.locator('settings-password-modal .modal-msg')).toContainText('Passwords do not match')
  await passwordSubpage.locator('.ui-modal__actions').getByRole('button', { name: 'Cancel' }).click()
  const discard = page.getByRole('alertdialog', { name: 'Discard changes?' })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Keep editing' }).click()
  await expect(discard).toHaveCount(0)
  await expect(passwordSubpage).toBeVisible()
  await passwordSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Discard' }).click()
  await expect(passwordSubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)

  // The first regenerate is refused until a passkey step-up is verified.
  let regenerateCalls = 0
  await page.route('**/api/v1/users/me/recovery-codes/regenerate', (route) => {
    regenerateCalls += 1
    if (regenerateCalls === 1) {
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'passkey_required' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ recovery_codes: Array.from({ length: 8 }, (_, index) => `C0DE${index}0000ABCDEFGHJKM`) })
    })
  })
  await page.route('**/api/v1/users/me/passkeys/assert/start', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ceremony_id: 'assert-1', options: { publicKey: { challenge: 'AAAA', allowCredentials: [] } } })
  }))
  await page.route('**/api/v1/users/me/passkeys/assert/finish', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ verified: true })
  }))
  await page.evaluate(() => {
    navigator.credentials.get = async () => ({
      id: 'cred-1',
      rawId: new Uint8Array([1]).buffer,
      type: 'public-key',
      response: {
        clientDataJSON: new Uint8Array([2]).buffer,
        authenticatorData: new Uint8Array([3]).buffer,
        signature: new Uint8Array([4]).buffer,
        userHandle: null
      },
      getClientExtensionResults: () => ({})
    })
  })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.locator('[data-action="open-recovery"]').click()
  const recoverySubpage = page.getByRole('region', { name: 'Regenerate recovery codes' })
  await expect(recoverySubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Regenerate recovery codes' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Generate new codes' }).click()
  const generatedCodes = recoverySubpage.locator('.code-grid li')
  await expect(generatedCodes).toHaveCount(8)
  await expect(generatedCodes.nth(0).locator('ui-copy-field input')).toHaveValue('C0DE-0000-0ABC-DEFG-HJKM')
  await expect(recoverySubpage.locator('.ui-copy-field__button').first()).toHaveAttribute('aria-label', 'Copy code 1')
  await recoverySubpage.locator('.ui-copy-field__button').first().click()
  await expect(recoverySubpage.locator('.ui-copy-field__button').first()).toHaveAttribute('aria-label', 'Code 1 copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('C0DE00000ABCDEFGHJKM')
  await recoverySubpage.getByRole('button', { name: 'Back' }).click()
  await expect(recoverySubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)

  await page.locator('[data-action="open-delete-account"]').click()
  await expect(page.getByRole('dialog', { name: 'Delete account' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete permanently' })).toBeDisabled()
  await page.locator('input[name="confirmWord"]').fill('DELETE')
  await expect(page.getByRole('button', { name: 'Delete permanently' })).toBeEnabled()
  await page.getByRole('button', { name: 'Cancel' }).click()

  // Privacy -> Blocked users
  if (isMobile) {
    await page.locator('[data-action="mobile-back"]').click()
  }
  await page.locator('[data-settings-section="privacy"]').click()

  // Privacy -> Passkeys: the server ceremony is mocked and the WebAuthn
  // prompt is stubbed, so the list/add/remove flow runs in the browser.
  let passkeys = [{ id: 'pk-1', name: 'Laptop', created_at: '2026-12-01T00:00:00Z', last_used_at: null }]
  await page.route(/\/api\/v1\/users\/me\/passkeys$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ passkeys })
  }))
  await page.route(/\/api\/v1\/users\/me\/passkeys\/[^/]+$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    passkeys = passkeys.filter((item) => !route.request().url().endsWith(item.id))
    return route.fulfill({ status: 204, body: '' })
  })
  await page.route('**/api/v1/users/me/passkeys/register/start', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ceremony_id: 'cer-1',
      options: { publicKey: { challenge: 'AAAA', user: { id: 'AAAA' }, excludeCredentials: [] } }
    })
  }))
  await page.route('**/api/v1/users/me/passkeys/register/finish', (route) => {
    const created = { id: 'pk-2', name: 'Phone', created_at: '2026-12-02T00:00:00Z', last_used_at: null }
    passkeys = [created, ...passkeys]
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ passkey: created })
    })
  })
  await page.evaluate(() => {
    navigator.credentials.create = async () => ({
      id: 'cred-1',
      rawId: new Uint8Array([1, 2, 3]).buffer,
      type: 'public-key',
      response: {
        clientDataJSON: new Uint8Array([4]).buffer,
        attestationObject: new Uint8Array([5]).buffer,
        getTransports: () => ['internal']
      },
      getClientExtensionResults: () => ({})
    })
  })

  await page.locator('[data-action="open-passkeys"]').click()
  const passkeysSubpage = page.getByRole('region', { name: 'Passkeys' })
  await expect(passkeysSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Passkeys' })).toHaveCount(0)
  await expect(page.locator('settings-passkeys-modal [data-passkey-id="pk-1"]')).toContainText('Laptop')
  await page.locator('settings-passkeys-modal [data-remove-passkey="pk-1"]').click()
  await expect(page.locator('settings-passkeys-modal')).toContainText('No passkeys yet')
  await page.locator('settings-passkeys-modal [data-testid="passkey-name"]').fill('Phone')
  await page.locator('settings-passkeys-modal [data-testid="add-passkey"]').click()
  await expect(page.locator('settings-passkeys-modal [data-passkey-id="pk-2"]')).toContainText('Phone')
  await passkeysSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(passkeysSubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=privacy/)

  await page.locator('[data-action="open-blocked"]').click()
  const blockedSubpage = page.getByRole('region', { name: 'Blocked users' })
  await expect(blockedSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Blocked users' })).toHaveCount(0)
  await page.locator('input[name="blockUser"]').fill('spammer-42')
  await page.getByRole('button', { name: 'Block', exact: true }).click()
  await expect(page.locator('settings-blocked-modal .modal-list')).toContainText('spammer-42')
  await page.getByRole('button', { name: 'Unblock' }).click()
  await expect(page.locator('settings-blocked-modal .modal-list')).toContainText('No blocked users yet')
  await blockedSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(blockedSubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=privacy/)
})

test('chat room modals operate live: members, invite, nicknames and delete @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await openApp(page, '/app/')

  // 2. Chat Room Settings -> Members, Invite, Nicknames
  await clickRail(page, 'core.chat', isMobile)
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Modal Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  await page.locator('[data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await page.locator('[data-action="open-room-members"]').click()
  const membersSubpage = page.getByRole('region', { name: 'Room members' })
  await expect(membersSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Room members' })).toHaveCount(0)
  await expect(membersSubpage.locator('.ui-modal__back ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
  // Subpages focus the header back control, never a text input that would
  // immediately open the phone keyboard.
  await expect(membersSubpage.getByRole('button', { name: 'Back' })).toBeFocused()
  await expect(page.locator('chat-room-members-modal input[data-testid="add-member-input"]')).not.toBeFocused()
  await membersSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(membersSubpage).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await expect(page.locator('[data-action="open-room-members"]')).toBeFocused()

  // Invites are managed against the server: mock the three endpoints so the
  // modal's create/regenerate/revoke flow runs without a backend.
  let invites = [{ id: 'inv-1', max_uses: 10, current_uses: 0 }]
  await page.route(/\/api\/v1\/rooms\/[^/]+\/invites$/, (route) => {
    if (route.request().method() === 'POST') {
      const created = { id: `inv-${invites.length + 1}`, code: `CODE${invites.length + 1}`, max_uses: 10, current_uses: 0 }
      invites = [created, ...invites]
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ invites }) })
  })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/invites\/[^/]+$/, (route) => {
    const id = route.request().url().split('/').pop()
    invites = invites.filter((invite) => invite.id !== id)
    return route.fulfill({ status: 204, body: '' })
  })

  await page.locator('[data-action="open-room-invite"]').click()
  const inviteSubpage = page.getByRole('region', { name: 'Room invites' })
  await expect(inviteSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Room invites' })).toHaveCount(0)
  // The pre-existing invite has no code in this session (the server only
  // returns codes on creation), so it renders without copy/share controls.
  await expect(page.locator('chat-room-invite-modal .modal-list li')).toHaveCount(1)
  await expect(page.locator('chat-room-invite-modal .modal-list li').first()).toContainText('Code hidden')
  await page.getByRole('button', { name: 'Create invite link' }).click()
  await expect(page.locator('chat-room-invite-modal .modal-list li')).toHaveCount(2)
  // QR and share are available per freshly created invite (the first row).
  await page.locator('chat-room-invite-modal [data-qr-code]').first().click()
  await expect(page.locator('chat-room-invite-modal .invite-row__qr img')).toBeVisible()
  await page.locator('chat-room-invite-modal [data-share-code]').first().click()
  await expect(page.locator('chat-room-invite-modal [data-copy-code]').first()).toHaveText('Copied')

  // Regenerate is confirmed, creates the new link first and revokes the old.
  const freshRow = page.locator('chat-room-invite-modal .modal-list li').first()
  await freshRow.locator('[data-regenerate-code]').click()
  await expect(freshRow.locator('.invite-row__confirm')).toBeVisible()
  await freshRow.locator('[data-confirm-cancel]').click()
  await expect(freshRow.locator('.invite-row__confirm')).toBeHidden()
  await freshRow.locator('[data-regenerate-code]').click()
  await freshRow.locator('[data-confirm-ok]').click()
  await expect(page.locator('chat-room-invite-modal [role="status"]')).toContainText('revoked')
  await expect(page.locator('chat-room-invite-modal .modal-list li')).toHaveCount(2)

  // Revoke removes the invite from the list.
  const revokeRow = page.locator('chat-room-invite-modal .modal-list li').first()
  await revokeRow.locator('[data-revoke-code]').click()
  await revokeRow.locator('[data-confirm-ok]').click()
  await expect(page.locator('chat-room-invite-modal [role="status"]')).toContainText('Invite revoked')
  await expect(page.locator('chat-room-invite-modal .modal-list li')).toHaveCount(1)
  await inviteSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(inviteSubpage).toHaveCount(0)

  // A spoken message gives the nickname modal a member to alias offline.
  const nickComposer = page.locator('chat-composer-bar textarea')
  await nickComposer.fill('hello nicknames')
  await nickComposer.press('Enter')

  await page.locator('[data-action="open-room-nicknames"]').click()
  const nicknameSubpage = page.getByRole('region', { name: 'Room nicknames' })
  await expect(nicknameSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Room nicknames' })).toHaveCount(0)
  // Subpages use the header back chevron, not a close X or duplicate Back action.
  await expect(nicknameSubpage.locator('.ui-modal__close')).toBeHidden()
  await expect(nicknameSubpage.getByRole('button', { name: 'Back' })).toHaveCount(1)
  const nicknameInput = nicknameSubpage.locator('input[name="nickname"]').first()
  await nicknameInput.fill('Captain')
  await nicknameSubpage.getByRole('button', { name: 'Save nickname' }).click()
  await expect(page.locator('chat-room-nicknames-modal .modal-status')).toContainText('Saved')
  await nicknameSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(nicknameSubpage).toHaveCount(0)

  // The alias is stored per member and shown as the message sender.
  await expect(page.locator('chat-thread-view .chat-msg__meta')).toContainText('Captain')
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await page.locator('[data-action="open-room-nicknames"]').click()
  const reopenedNicknames = page.getByRole('region', { name: 'Room nicknames' })
  await expect(reopenedNicknames).toBeVisible()
  await expect(page.locator('chat-room-nicknames-modal input[name="nickname"]').first()).toHaveValue('Captain')
  await reopenedNicknames.getByRole('button', { name: 'Back' }).click()
  await expect(reopenedNicknames).toHaveCount(0)

  // Ownership transfer lives in Danger zone and slides in as a subpage.
  await openRoomPage(page, 'danger')
  await page.locator('[data-action="open-room-transfer"]').click()
  const transferSubpage = page.getByRole('region', { name: 'Transfer ownership' })
  await expect(transferSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Transfer ownership' })).toHaveCount(0)
  await expect(transferSubpage.locator('[data-testid="transfer-status"]')).toBeHidden()
  await transferSubpage.getByRole('button', { name: 'Back' }).click()
  await expect(transferSubpage).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
})

test('chat thread uses the theme-aware default wallpaper @chat @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await createRoom(page, 'Wallpaper')
  const surface = page.locator('chat-thread-view .chat-thread__messages')
  await expect(surface).toBeVisible()
  // The empty state is transparent so it does not cover the room wallpaper.
  const emptyState = page.locator('chat-thread-view util-empty-state .util-empty')
  await expect(emptyState).toBeVisible()
  await expect(emptyState).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

  const lightAsset = await page.request.get('/assets/wallpaper/default_light.webp')
  expect(lightAsset.status()).toBe(200)
  const darkAsset = await page.request.get('/assets/wallpaper/default_dark.webp')
  expect(darkAsset.status()).toBe(200)

  const style = await surface.evaluate((el) => {
    const css = getComputedStyle(el)
    return { image: css.backgroundImage, size: css.backgroundSize, position: css.backgroundPosition, repeat: css.backgroundRepeat }
  })
  expect(style.image).toContain('/assets/wallpaper/default_light.webp')
  expect(style.size).toBe('378px auto')
  expect(style.position).toBe('50% 0%')
  expect(style.repeat).toBe('repeat')

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => surface.evaluate((el) => getComputedStyle(el).backgroundImage))
    .toContain('/assets/wallpaper/default_dark.webp')

  await page.emulateMedia({ colorScheme: 'light' })
  await expect.poll(() => surface.evaluate((el) => getComputedStyle(el).backgroundImage))
    .toContain('/assets/wallpaper/default_light.webp')
})

test('backgrounding engages the privacy screen @security', async ({ page }) => {
  await openApp(page, '/app/')
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-privacy', 'visible')

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(html).toHaveAttribute('data-privacy', 'hidden')
  const cover = await page.evaluate(() => getComputedStyle(document.body, '::after').position)
  expect(cover).toBe('fixed')

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(html).toHaveAttribute('data-privacy', 'visible')
})

test('rooms can be reordered with the keyboard and keep the order @chat @critical', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
  })
  let patchedOrder = null
  await page.route('**/api/v1/users/me/room-order', (route) => {
    patchedOrder = route.request().postDataJSON()?.room_ids ?? null
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ room_ids: patchedOrder ?? [], user_seq: 1 })
    })
  })
  await page.goto('/app/')
  for (const name of ['First Room', 'Second Room']) {
    await page.locator('[data-action="create-room"]').first().click()
    await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
    await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
    await page.locator('chat-room-create [data-modal-confirm]').click()
    await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
    if (isMobile) await page.locator('[data-action="mobile-back"]').click()
    await expect(page.locator('chat-room-list')).toBeVisible()
  }

  const rows = page.locator('chat-room-list li[data-room-id]')
  const firstId = await rows.first().getAttribute('data-room-id')
  const secondId = await rows.nth(1).getAttribute('data-room-id')

  await rows.first().locator('button.c-list-btn').press('Alt+ArrowDown')

  await expect(rows.first()).toHaveAttribute('data-room-id', secondId)
  await expect(rows.nth(1)).toHaveAttribute('data-room-id', firstId)
  // The new order is pushed to the server for the other devices.
  await expect.poll(() => patchedOrder).toEqual([secondId, firstId])
})

test('a pending generated username gates the app @auth', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => sessionStorage.setItem('atoll_pending_username', 'coral-quiet-dolphin-lagoon-4729'))
  await openApp(page, '/app/')
  await page.waitForURL(/\/username-save\//)
  await expect(page.locator('app-auth-username-save')).toBeVisible()
})


test('the link page shows the code and waits for approval @security', async ({ page }) => {
  await page.route('**/api/v1/devices/link', (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ link_id: 'lnk_test', code: 'ABCD-1234', expires_at: '2030-01-01T00:00:00Z' })
  }))
  await page.route('**/api/v1/devices/link/lnk_test', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'pending', platform: 'web', code: 'ABCD-1234', approver_pubkey: null, sealed_bundle: null })
  }))

  await page.goto('/link/')
  await expect(page.locator('.link-code')).toHaveText(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
  await expect(page.locator('.link-manual dd').first()).toHaveText('lnk_test')
  await expect(page.locator('.auth-form__message')).toContainText('Waiting for approval')
})

test('approving a linked device mints a session and seals the key bundle @security', async ({ page }) => {
  const newDevice = createLinkKeys()
  const linkId = 'lnk_approve'
  const linkSecret = 'test-link-secret'
  const newSessionToken = 'new-session-token'
  const deviceId = 'dev_new_device'
  const expectedCode = linkCode(newDevice.publicKey)
  let approveBody = null
  let bundleBody = null

  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    // A valid base64url key: auth boot derives the profile key from it.
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    sessionStorage.setItem('atoll_sec:derived:preferences_key', 'test-preferences-key')
    sessionStorage.setItem('atoll_sec:derived:display_name_key', 'test-display-name-key')
    sessionStorage.setItem('atoll_sec:derived:device_name_key', 'test-device-name-key')
  })

  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  let releaseDevices
  const devicesGate = new Promise((resolve) => { releaseDevices = resolve })
  await page.route('**/api/v1/users/me/devices', async (route) => {
    await devicesGate
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ devices: [] })
    })
  })
  await page.route(`**/api/v1/devices/link/${linkId}`, async (route) => {
    expect(route.request().headers().authorization).toBe(`Link ${linkSecret}`)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'pending',
        platform: 'web',
        code: 'IGNORED-SERVER-CODE',
        ephemeral_pubkey: toBase64Url(newDevice.publicKey),
        approver_pubkey: null,
        sealed_bundle: null
      })
    })
  })
  await page.route(`**/api/v1/devices/link/${linkId}/approve`, async (route) => {
    expect(route.request().headers().authorization).toBe('Bearer test-session-token')
    approveBody = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ session_token: newSessionToken, device_id: deviceId })
    })
  })
  await page.route(`**/api/v1/devices/link/${linkId}/bundle`, async (route) => {
    expect(route.request().headers().authorization).toBe('Bearer test-session-token')
    bundleBody = route.request().postDataJSON()
    await route.fulfill({ status: 204, body: '' })
  })

  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await page.locator('[data-action="open-devices"]').click()
  const modal = page.locator('settings-devices-modal ui-modal[presentation="subpage"]')
  await expect(modal).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Linked devices' })).toHaveCount(0)
  // Device rows are replaced by a skeleton while the request is in flight.
  await expect(modal.locator('ui-skeleton').first()).toBeVisible()
  const deviceStatus = modal.locator('p.c-meta[role="status"]')
  await expect(deviceStatus).toHaveText('Loading devices…')
  const hiddenLoadingStatus = await deviceStatus.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return { position: getComputedStyle(el).position, width: rect.width, height: rect.height }
  })
  expect(hiddenLoadingStatus.position).toBe('absolute')
  expect(hiddenLoadingStatus.width).toBeLessThanOrEqual(1)
  expect(hiddenLoadingStatus.height).toBeLessThanOrEqual(1)
  releaseDevices()
  await expect(modal.locator('ui-skeleton').first()).toBeHidden()
  await expect(deviceStatus).toHaveText('1 active device(s)')
  await expect(deviceStatus).not.toHaveCSS('position', 'absolute')
  await modal.locator('input[name="linkId"]').fill(linkId)
  await modal.locator('input[name="linkSecret"]').fill(linkSecret)
  await modal.locator('[data-action="check-device-link"]').click()

  // The code is derived locally from the new device's public key.
  await expect(modal.locator('.approve-device__code')).toHaveText(expectedCode)
  await modal.locator('[data-action="approve-device"]').click()
  await expect(modal.locator('.modal-msg')).toContainText('Device approved')

  expect(approveBody.code).toBe(expectedCode)
  expect(fromBase64Url(approveBody.approver_pubkey)).toHaveLength(32)
  expect(bundleBody.sealed_bundle).toBeTruthy()

  const bundle = await openBundle({
    sealed: bundleBody.sealed_bundle,
    linkId,
    newDevicePrivateKey: newDevice.privateKey,
    approverPublicKey: fromBase64Url(approveBody.approver_pubkey)
  })
  expect(bundle).toEqual({
    identity_private_key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    preferences_key: 'test-preferences-key',
    display_name_key: 'test-display-name-key',
    device_name_key: 'test-device-name-key',
    session_token: newSessionToken,
    user_id: 'user-test',
    device_id: deviceId
  })
})


test('mobile off-canvas drawers show the header back chevron and close @chat @responsive', async ({ page }, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile'
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Drawer Back Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  await page.locator('[data-action="room-settings"]').click()
  const dialog = page.getByRole('dialog', { name: 'Room settings' })
  await expect(dialog).toBeVisible()
  const back = dialog.locator('.ui-modal__back')
  if (isMobile) {
    await expect(back).toBeVisible()
    await expect(back).toHaveAttribute('aria-label', 'Back')
    await expect(back.locator('ui-icon')).toHaveAttribute('name', 'alt-arrow-left')
    const titleBox = await dialog.locator('.ui-modal__title').boundingBox()
    const backBox = await back.boundingBox()
    expect(backBox.x + backBox.width).toBeLessThanOrEqual(titleBox.x + 1)
    await back.click()
    await expect(page.locator('surface-host .surface-host__overlay')).toBeHidden()
    await expect(dialog).toHaveCount(0)
  } else {
    await expect(back).toBeHidden()
  }
})

test('settings submenus slide with translate/opacity transitions and restore focus @settings', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()

  const trigger = page.locator('[data-action="open-devices"]')
  await trigger.click()
  const subpageModal = page.locator('settings-detail-view .settings-detail__subpage ui-modal[presentation="subpage"] .ui-modal')
  await expect(subpageModal).toBeVisible()
  const motion = await subpageModal.evaluate((el) => {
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
  await expect.poll(async () => subpageModal.evaluate((el) => getComputedStyle(el).translate)).toBe('0px')

  const back = page.getByRole('region', { name: 'Linked devices' }).getByRole('button', { name: 'Back' })
  await back.click()
  await expect(page.locator('settings-detail-view .settings-detail__subpage > *')).toHaveCount(0)
  await expect(trigger).toBeFocused()

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await trigger.click()
  const reduced = await page.locator('settings-detail-view .settings-detail__subpage ui-modal[presentation="subpage"] .ui-modal').evaluate((el) => {
    const css = getComputedStyle(el)
    return { transition: css.transitionDuration, translate: css.translate }
  })
  expect(parseFloat(reduced.transition)).toBeLessThanOrEqual(0.001)
  expect(reduced.translate).toBe('0px')
})
