import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'

const createRoom = async (page, name) => {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
}

test('Settings Voice & audio exposes per-scope noise cancellation switches @settings', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test' })
  }))
  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=voice')
  const section = page.locator('settings-section-voice')
  await expect(section).toBeVisible()
  await expect(section).toContainText('Noise cancellation applies to live calls, Hangout sessions, and voice recordings.')
  await expect(section).toContainText('Echo cancellation and volume normalization stay active.')
  for (const scope of ['calls', 'sessions', 'recordings']) {
    const toggle = section.locator(`[data-setting-key="voiceEnhance.${scope}.noiseCancellation"]`)
    await expect(toggle).toBeVisible()
    await expect(toggle.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true')
  }

  await section.locator('[data-setting-key="voiceEnhance.recordings.noiseCancellation"]').click()
  await expect(section.locator('[data-setting-key="voiceEnhance.recordings.noiseCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await page.locator('[data-settings-section="calls"]').click()
  await expect(page.locator('settings-section-voice')).toBeHidden()
  await page.locator('[data-settings-section="voice"]').click()
  await expect(section).toBeVisible()
  await expect(section.locator('[data-setting-key="voiceEnhance.recordings.noiseCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
})

test('active call exposes the noise-cancellation control and persists its scope setting @calls', async ({ page }) => {
  const vendorRequests = []
  page.on('request', (request) => {
    if (request.url().includes('/vendor/gigaedge/')) vendorRequests.push(new URL(request.url()).pathname)
  })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-voice', participants: [] })
  }))
  await openApp(page, '/app/')
  await createRoom(page, 'Lounge')
  await page.locator('[data-action="room-voice-call"]').click()
  const preCallDialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(preCallDialog).toBeVisible()
  await preCallDialog.locator('[data-modal-confirm]').click()

  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
  const noiseButton = page.locator('calls-in-call [data-action="toggle-noise-cancellation"]')
  await expect(noiseButton).toBeVisible()
  await expect(noiseButton).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => vendorRequests.some((path) => path.endsWith('/models/quality48.enhance'))).toBe(true)
  await expect.poll(() => vendorRequests.some((path) => path.endsWith('/dist/index.js'))).toBe(true)

  await noiseButton.click()
  await expect(noiseButton).toHaveAttribute('aria-pressed', 'false')
  await expect(noiseButton).toHaveAttribute('data-active', 'false')
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
  await expect(page.locator('calls-history-view')).toBeVisible()

  await page.evaluate(() => {
    const host = document.querySelector('surface-host')
    host._resolvedClientContext.router.navigate({
      rail: 'core.settings',
      list: 'settings',
      detail: 'settings-section',
      id: 'voice'
    })
  })
  await expect(page).toHaveURL(/rail=core\.settings.*id=voice/)
  await expect(page.locator('settings-section-voice')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-setting-key="voiceEnhance.calls.noiseCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
})

test('call still starts with browser processing when GigaEdge assets fail to load @calls', async ({ page }) => {
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-fallback', participants: [] })
  }))
  await page.route(/\/vendor\/gigaedge\/.*/, (route) => route.abort())
  await openApp(page, '/app/')
  await createRoom(page, 'Fallback Room')
  await page.locator('[data-action="room-voice-call"]').click()
  const preCallDialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(preCallDialog).toBeVisible()
  await preCallDialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
  const noiseButton = page.locator('calls-in-call [data-action="toggle-noise-cancellation"]')
  await expect(noiseButton).toBeVisible()
  await noiseButton.click()
  await expect(noiseButton).toHaveAttribute('aria-pressed', 'false')
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
})
