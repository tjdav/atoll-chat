import { expect, test } from '@playwright/test'
import { BASE_URL, ensureOwnerSession, loginUser, pageAuth, registerUser, waitForAppShell } from './helpers.js'

const relayUp = async () => {
  try {
    const response = await fetch('http://127.0.0.1:6001/up')
    return response.ok
  } catch {
    return false
  }
}

test('answering on one device stops the same account another device ringing @calls @realtime @slow', async ({ page, browser }) => {
  test.skip(process.env.ATOLL_E2E_REALTIME !== '1' || !(await relayUp()),
    'Incoming call specs need ATOLL_E2E_REALTIME=1 and the Sockudo relay (scripts/start-e2e-sockudo.sh)')
  test.setTimeout(180_000)

  await ensureOwnerSession(page)
  const aliceHeaders = { ...(await pageAuth(page)), 'content-type': 'application/json' }
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Multi Device Ring Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  const invite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({ max_uses: 1, expires_in_hours: 24 })
  })).json()
  const bobContext1 = await browser.newContext()
  const bobContext2 = await browser.newContext()
  const bobPage1 = await bobContext1.newPage()
  const bobPage2 = await bobContext2.newPage()
  const bobUsername = `e2e-multidevice-${Date.now()}`
  const bobPassword = 'correct horse battery staple'
  try {
    await registerUser(bobPage1, bobUsername, bobPassword, invite.code)
    await loginUser(bobPage1, bobUsername, bobPassword)
    await waitForAppShell(bobPage1)

    await expect.poll(async () => {
      const headers = await pageAuth(bobPage1)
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

    // Bob's second device logs in after membership is established, then both
    // Bob devices reload so boot subscribes the room channel.
    await loginUser(bobPage2, bobUsername, bobPassword)
    await waitForAppShell(bobPage2)
    await bobPage1.reload()
    await bobPage2.reload()
    await waitForAppShell(bobPage1)
    await waitForAppShell(bobPage2)
    await bobPage1.waitForTimeout(1500)
    await bobPage2.waitForTimeout(1500)

    await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
    await waitForAppShell(page)
    await page.locator('[data-action="room-voice-call"]').click()
    const dialog = page.getByRole('dialog', { name: 'Start a call' })
    await expect(dialog).toBeVisible()
    await dialog.locator(`[data-room-id="${roomId}"]`).click()
    await dialog.locator('[data-modal-confirm]').click()
    await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })

    await expect(bobPage1.locator('calls-incoming [data-testid="accept"]')).toBeVisible({ timeout: 20_000 })
    await expect(bobPage2.locator('calls-incoming [data-testid="accept"]')).toBeVisible({ timeout: 20_000 })

    await bobPage1.locator('calls-incoming [data-testid="accept"]').click()
    await expect(bobPage1.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible({ timeout: 20_000 })
    await expect(bobPage2.locator('calls-incoming')).toHaveCount(0, { timeout: 5_000 })

    await page.locator('[data-action="end-call"]').click()
    await expect(page.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })
    await expect(bobPage1.locator('calls-in-call-view [data-call-state="idle"]')).toBeVisible({ timeout: 15_000 })
  } finally {
    await bobContext1.close()
    await bobContext2.close()
  }
})
