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

test('typing indicators travel over the realtime relay @realtime', async ({ page, browser }) => {
  test.skip(process.env.ATOLL_E2E_REALTIME !== '1' || !(await relayUp()),
    'Realtime specs need ATOLL_E2E_REALTIME=1 and the Sockudo relay (scripts/start-e2e-sockudo.sh)')
  test.setTimeout(180_000)

  await ensureOwnerSession(page)
  const aliceHeaders = { ...(await pageAuth(page)), 'content-type': 'application/json' }

  // Alice creates a room and lands in it.
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Typing Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))

  // Bob registers in a second browser context.
  const invite = await (await fetch(`${BASE_URL}/api/v1/admin/invites`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({ max_uses: 1, expires_in_hours: 24 })
  })).json()
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  const bobUsername = `e2e-bob-${Date.now()}`
  const bobPassword = 'correct horse battery staple'
  try {
    await registerUser(bobPage, bobUsername, bobPassword, invite.code)
    await loginUser(bobPage, bobUsername, bobPassword)
    await waitForAppShell(bobPage)

    // Bob's device publishes key packages at boot; adding needs them.
    await expect.poll(async () => {
      const headers = await pageAuth(bobPage)
      const body = await (await fetch(`${BASE_URL}/api/v1/keypackages/count`, { headers })).json()
      return Number(body.total ?? 0)
    }, { timeout: 20_000 }).toBeGreaterThan(0)

    // Alice adds Bob to the room so both share the room channel.
    await page.locator('[data-action="room-settings"]').click()
    await page.locator('[data-action="open-room-members"]').click()
    await page.locator('[data-testid="add-member-input"]').fill(bobUsername)
    await page.locator('[data-testid="add-member"]').click()
    await expect(page.locator('chat-room-members-modal [data-testid="status"]'))
      .toContainText(`Added ${bobUsername}`, { timeout: 30_000 })
    await page.getByRole('region', { name: 'Room members' }).getByRole('button', { name: 'Back' }).click()
    await page.getByRole('dialog', { name: 'Room settings' }).getByRole('button', { name: 'Done' }).click()

    // Bob opens the same room (a fresh load processes the MLS welcome).
    await bobPage.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
    await waitForAppShell(bobPage)
    await expect(bobPage.locator('chat-thread-view')).toBeVisible()

    // Both sockets connect at boot. Typing start is emitted on the first
    // input, so retry with a clear (stop) between attempts until Bob sees it.
    const aliceComposer = page.locator('chat-composer-bar textarea')
    const bobTyping = bobPage.locator('chat-thread-view .thread__typing')
    let seen = false
    for (let attempt = 0; attempt < 12 && !seen; attempt += 1) {
      await aliceComposer.fill(`typing ${attempt}`)
      try {
        await expect(bobTyping).toBeVisible({ timeout: 1000 })
        seen = true
      } catch {
        await aliceComposer.fill('')
        await bobPage.waitForTimeout(300)
      }
    }
    expect(seen).toBe(true)

    // Clearing the composer sends the stop event and hides the indicator.
    await aliceComposer.fill('')
    await expect(bobTyping).toBeHidden({ timeout: 10_000 })
  } finally {
    await bobContext.close()
  }
})
