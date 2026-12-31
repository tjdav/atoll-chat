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

test('a disappearing timer syncs live and a kick removes the member from the open room @chat @realtime @slow', async ({ page, browser }) => {
  test.skip(process.env.ATOLL_E2E_REALTIME !== '1' || !(await relayUp()),
    'Moderation specs need ATOLL_E2E_REALTIME=1 and the Sockudo relay (scripts/start-e2e-sockudo.sh)')
  test.setTimeout(240_000)

  await ensureOwnerSession(page)
  const aliceHeaders = { ...(await pageAuth(page)), 'content-type': 'application/json' }

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Realtime Moderation Room')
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
  const bobUsername = `e2e-mod-${Date.now()}`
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

    // Bob processes the welcome and opens the room so his socket subscribes.
    await bobPage.reload()
    await waitForAppShell(bobPage)
    await expect(bobPage.locator('chat-room-list button', { hasText: 'Realtime Moderation Room' }))
      .toBeVisible({ timeout: 20_000 })
    await bobPage.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
    await waitForAppShell(bobPage)
    await expect(bobPage.locator('chat-thread-view')).toBeVisible()

    // Alice enables a 24h disappearing timer; Bob's open room picks it up live.
    await page.locator('[data-action="room-settings"]').click()
    const settings = page.getByRole('dialog', { name: 'Room settings' })
    await expect(settings).toBeVisible()
    await settings.locator('[data-room-page="retention"]').click()
    const retentionPage = page.locator('chat-room-settings-modal .room-subpage-layer')
    const timerPatch = page.waitForResponse(
      (res) => res.request().method() === 'PATCH' && new RegExp(`/api/v1/rooms/${roomId}$`).test(res.url())
    )
    await retentionPage.locator('select[name="disappearingTimer"]').selectOption('86400')
    expect((await timerPatch).ok()).toBe(true)
    await retentionPage.getByRole('button', { name: 'Back' }).click()
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(bobPage.locator('[data-disappearing-banner]')).toBeVisible({ timeout: 15_000 })

    // A message sent under the timer renders with the badge on Bob's client.
    const composer = page.locator('chat-composer-bar textarea')
    await composer.fill('ephemeral live sync')
    await composer.press('Enter')
    const bobMessage = bobPage.locator('.chat-msg', { hasText: 'ephemeral live sync' }).last()
    await expect(bobMessage).toBeVisible({ timeout: 15_000 })
    await expect(bobMessage.locator('[data-disappearing-badge]')).toBeVisible()

    // Alice kicks Bob while Bob has the room open; the relay event removes him.
    const bobMe = await (await fetch(`${BASE_URL}/api/v1/users/me`, { headers: await pageAuth(bobPage) })).json()
    await page.locator('[data-action="room-settings"]').click()
    await page.locator('[data-action="open-room-members"]').click()
    const membersDialog = page.getByRole('region', { name: 'Room members' })
    await expect(membersDialog).toBeVisible()
    const bobRow = membersDialog.locator('.member-row', {
      has: page.locator(`[data-user-id="${bobMe.id}"]`)
    })
    await expect(bobRow).toHaveCount(1)
    await bobRow.locator('[data-action="member-actions"]').click()
    await bobRow.locator('[data-action="kick-member"]').click()
    await bobRow.locator('[data-action="confirm-kick"]').click()
    await expect(membersDialog.locator('[data-testid="status"]')).toContainText(/Removed/i)

    // Bob's open thread closes and the room disappears from his list without a reload.
    await expect(bobPage).not.toHaveURL(new RegExp(`id=${roomId}`), { timeout: 15_000 })
    await expect(bobPage.locator(`[data-room-id="${roomId}"]`)).toHaveCount(0, { timeout: 15_000 })

    // The server revoked access as well.
    await expect.poll(async () => {
      const res = await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
        headers: await pageAuth(bobPage)
      })
      return res.status
    }, { timeout: 15_000 }).toBeGreaterThanOrEqual(400)
  } finally {
    await bobContext.close()
  }
})
