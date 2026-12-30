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

test('message new/edit/delete and reactions travel over the realtime relay @realtime @chat @slow', async ({ page, browser }) => {
  test.skip(process.env.ATOLL_E2E_REALTIME !== '1' || !(await relayUp()),
    'Realtime specs need ATOLL_E2E_REALTIME=1 and the Sockudo relay (scripts/start-e2e-sockudo.sh)')
  test.setTimeout(240_000)

  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)
  const aliceHeaders = { ...(await pageAuth(page)), 'content-type': 'application/json' }

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Realtime Actions Room')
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
  const bobUsername = `e2e-bob-${Date.now()}`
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

    // Bob opens the room (boot sync + MLS welcome) and subscribes to its channel.
    await bobPage.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
    await waitForAppShell(bobPage)
    await expect(bobPage.locator('chat-thread-view')).toBeVisible()
    await bobPage.waitForTimeout(1500)

    // New message arrives live and decrypts on Bob's device.
    const aliceComposer = page.locator('chat-composer-bar textarea')
    await aliceComposer.fill('RT initial')
    await aliceComposer.press('Enter')
    const aliceBubble = page.locator('.chat-msg', { hasText: 'RT initial' }).last()
    await expect(aliceBubble).toBeVisible()
    // Wait for the optimistic id to be promoted to the server message id.
    await expect(aliceBubble).not.toHaveAttribute('data-message-id', /^msg-/)
    const bobBubble = bobPage.locator('.chat-msg', { hasText: 'RT initial' }).last()
    await expect(bobBubble).toBeVisible({ timeout: 20_000 })

    // Reaction added and removed live.
    await aliceBubble.locator('[data-action="react-msg"]').click()
    const quickMenu = page.locator('chat-quick-reactions')
    await expect(quickMenu).toBeVisible()
    await quickMenu.locator('[data-action="quick-reaction"]', { hasText: '👍' }).click()
    await expect(aliceBubble.locator('[data-reaction-emoji="👍"]')).toBeVisible()
    await expect(bobBubble.locator('[data-reaction-emoji="👍"]')).toBeVisible({ timeout: 15_000 })
    await expect(bobBubble.locator('[data-reaction-emoji="👍"]')).toContainText('1')

    await aliceBubble.locator('[data-reaction-badge]').click()
    const reactionDetails = page.locator('chat-reaction-details')
    await expect(reactionDetails).toBeVisible()
    const thumbsToggle = reactionDetails.locator('.reaction-details__toggle[data-reaction-emoji="👍"]')
    await expect(thumbsToggle).toHaveAttribute('aria-pressed', 'true')
    await thumbsToggle.click()
    await expect(aliceBubble.locator('[data-reaction-emoji="👍"]')).toHaveCount(0)
    await expect(bobBubble.locator('[data-reaction-emoji="👍"]')).toHaveCount(0, { timeout: 15_000 })

    // Edit propagates live with the edited marker.
    await aliceBubble.locator('[data-action="message-menu"]').click()
    await page.locator('ui-menu[role="menu"]').last().getByRole('menuitem', { name: 'Edit' }).click()
    await expect(page.locator('[data-composer-mode="edit"]')).toBeVisible()
    await aliceComposer.fill('RT edited')
    await aliceComposer.press('Enter')
    const bobEdited = bobPage.locator('.chat-msg', { hasText: 'RT edited' }).last()
    await expect(bobEdited).toBeVisible({ timeout: 15_000 })
    await expect(bobEdited.locator('[data-message-edited="true"]')).toHaveText('(edited)')
    const aliceEdited = page.locator('.chat-msg', { hasText: 'RT edited' }).last()
    await expect(aliceEdited).toBeVisible()
    await expect(aliceEdited.locator('[data-message-edited="true"]')).toBeVisible()

    // Unsend replaces the bubble with a tombstone on Bob's device.
    await expect(async () => {
      await aliceEdited.locator('[data-action="message-menu"]').click()
      await expect(page.locator('ui-menu').last()).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 10_000 })
    const menu = page.locator('ui-menu').last()
    await menu.locator('[data-menu-id="unsend"]').click()
    await expect(bobPage.locator('chat-thread-view .chat-msg__tombstone').last()).toBeVisible({ timeout: 15_000 })
    await expect(bobPage.locator('chat-thread-view')).not.toContainText('RT edited')
    guard.assertClean()
  } finally {
    await bobContext.close()
  }
})
