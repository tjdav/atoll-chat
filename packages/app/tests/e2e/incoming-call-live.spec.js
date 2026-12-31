import { expect, test } from '@playwright/test'
import { BASE_URL, attachStrictApiGuard, ensureOwnerSession, loginUser, pageAuth, registerUser, waitForAppShell } from './helpers.js'

const relayUp = async () => {
  try {
    const response = await fetch('http://127.0.0.1:6001/up')
    return response.ok
  } catch {
    return false
  }
}

test('incoming call rings over the realtime relay and can be declined or accepted @calls @realtime @slow', async ({ page, browser }) => {
  test.skip(process.env.ATOLL_E2E_REALTIME !== '1' || !(await relayUp()),
    'Incoming call specs need ATOLL_E2E_REALTIME=1 and the Sockudo relay (scripts/start-e2e-sockudo.sh)')
  test.setTimeout(240_000)

  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)
  const aliceHeaders = { ...(await pageAuth(page)), 'content-type': 'application/json' }

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Incoming Call Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  const invite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({ max_uses: 1, expires_in_hours: 24 })
  })).json()
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  const bobUsername = `e2e-call-${Date.now()}`
  const bobPassword = 'correct horse battery staple'
  try {
    await registerUser(bobPage, bobUsername, bobPassword, invite.code)
    await loginUser(bobPage, bobUsername, bobPassword)
    await waitForAppShell(bobPage)

    await expect.poll(async () => {
      const headers = await pageAuth(bobPage)
      const body = await (await fetch(`${BASE_URL}/api/v1/keypackages/count`, { headers })).json()
      return Number(body.total ?? 0)
    }, { timeout: 20_000 }).toBeGreaterThan(0)

    await page.locator('[data-action="room-settings"]').click()
    await page.locator('[data-action="open-room-members"]').click()
    await page.locator('[data-testid="add-member-input"]').fill(bobUsername)
    await page.locator('[data-testid="add-member"]').click()
    await expect(page.locator('chat-room-members-modal [data-testid="status"]'))
      .toContainText(`Added ${bobUsername}`, { timeout: 30_000 })
    await page.getByRole('region', { name: 'Room members' }).getByRole('button', { name: 'Back' }).click()
    await page.getByRole('dialog', { name: 'Room settings' }).getByRole('button', { name: 'Done' }).click()

    // Bob reloads on the room list so his boot subscription covers the room
    // channel even though he is not viewing the room.
    await bobPage.reload()
    await waitForAppShell(bobPage)
    await expect(bobPage.locator('chat-room-list button', { hasText: 'Incoming Call Room' })).toBeVisible({ timeout: 20_000 })
    await bobPage.waitForTimeout(1500)

    const startCall = async () => {
      await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
      await waitForAppShell(page)
      await page.locator('[data-action="room-voice-call"]').click()
      const dialog = page.getByRole('dialog', { name: 'Start a call' })
      await expect(dialog).toBeVisible()
      await dialog.locator(`[data-room-id="${roomId}"]`).click()
      await dialog.locator('[data-modal-confirm]').click()
      await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
    }

    // 1. Decline: Bob gets the incoming call overlay while on the room list.
    await startCall()
    await expect(bobPage.locator('calls-incoming [data-testid="decline"]')).toBeVisible({ timeout: 20_000 })
    await expect(bobPage.locator('calls-incoming [data-testid="accept"]')).toBeVisible()
    await bobPage.locator('calls-incoming [data-testid="decline"]').click()
    await expect(bobPage.locator('calls-incoming')).toHaveCount(0)
    await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
    await page.locator('[data-action="end-call"]').click()
    await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })

    // 2. Accept: Bob joins the call and enters the active call screen.
    await startCall()
    await expect(bobPage.locator('calls-incoming [data-testid="accept"]')).toBeVisible({ timeout: 20_000 })
    await bobPage.locator('calls-incoming [data-testid="accept"]').click()
    await expect(bobPage.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
    await expect(bobPage.locator('calls-in-call-view [data-call-timer="true"]')).toHaveText(/^\d{2}:\d{2}$/)

    // The initiator ends the call and both sides settle.
    await page.locator('[data-action="end-call"]').click()
    await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })
    await expect(bobPage.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })

    // 3. Callee ends: Bob (non-initiator, non-owner) hangs up; the server
    // settles the call on /leave and Alice also leaves the active call.
    await startCall()
    await expect(bobPage.locator('calls-incoming [data-testid="accept"]')).toBeVisible({ timeout: 20_000 })
    await bobPage.locator('calls-incoming [data-testid="accept"]').click()
    await expect(bobPage.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
    await bobPage.locator('[data-action="end-call"]').click()
    await expect(bobPage.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })

    guard.assertClean()
  } finally {
    await bobContext.close()
  }
})
