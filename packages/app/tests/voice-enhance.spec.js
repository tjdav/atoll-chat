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
  await expect(section).toContainText('Echo cancellation is configured under Calls and in call settings.')
  for (const scope of ['calls', 'sessions', 'recordings']) {
    const toggle = section.locator(`[data-setting-key="voiceEnhance.${scope}.noiseCancellation"]`)
    await expect(toggle).toBeVisible()
    await expect(toggle.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true')
  }
  await expect(section.locator('[data-setting-key="voiceEnhance.calls.echoCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'true')

  await section.locator('[data-setting-key="voiceEnhance.recordings.noiseCancellation"]').click()
  await expect(section.locator('[data-setting-key="voiceEnhance.recordings.noiseCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await page.locator('[data-settings-section="calls"]').click()
  await expect(page.locator('settings-section-voice')).toBeHidden()
  await page.locator('[data-settings-section="voice"]').click()
  await expect(section).toBeVisible()
  await expect(section.locator('[data-setting-key="voiceEnhance.recordings.noiseCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
})

test('active call settings adjusts noise and echo cancellation live and persists them @calls', async ({ page }) => {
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
  await expect.poll(() => vendorRequests.some((path) => path.endsWith('/models/quality48.enhance'))).toBe(true)
  await expect.poll(() => vendorRequests.some((path) => path.endsWith('/dist/index.js'))).toBe(true)

  await page.locator('calls-in-call [data-action="open-call-settings"]').click()
  const settings = page.locator('calls-in-call-settings')
  await expect(settings).toBeVisible()
  const noiseSwitch = settings.locator('[data-setting-key="voiceEnhance.calls.noiseCancellation"]')
  const echoSwitch = settings.locator('[data-setting-key="voiceEnhance.calls.echoCancellation"]')
  await expect(noiseSwitch.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true')
  await expect(echoSwitch.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true')

  await noiseSwitch.click()
  await expect(noiseSwitch.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await echoSwitch.click()
  await expect(echoSwitch.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await expect(settings).toContainText('Echo cancellation is off')
  await expect.poll(() => page.evaluate(() => {
    const call = document.querySelector('surface-host')._resolvedClientContext.call
    return { noise: call.active()?.noiseCancellation, echo: call.active()?.echoCancellation }
  })).toEqual({ noise: false, echo: false })
  await settings.locator('[data-action="close-call-settings"]').click()
  await expect(settings).toBeHidden()
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
  await expect(page.locator('calls-history-view')).toBeVisible()
  await expect(page).toHaveURL(/rail=core\.calls&list=calls&detail=call$/)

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
  await expect(page.locator('[data-setting-key="voiceEnhance.calls.echoCancellation"] [role="switch"]')).toHaveAttribute('aria-checked', 'false')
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
  await page.locator('calls-in-call [data-action="open-call-settings"]').click()
  const settings = page.locator('calls-in-call-settings')
  const noiseSwitch = settings.locator('[data-setting-key="voiceEnhance.calls.noiseCancellation"]')
  await expect(noiseSwitch).toBeVisible()
  await noiseSwitch.click()
  await expect(noiseSwitch.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await settings.locator('[data-action="close-call-settings"]').click()
  await page.locator('[data-action="end-call"]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible()
})
