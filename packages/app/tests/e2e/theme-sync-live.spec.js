import { expect, test } from '@playwright/test'
import {
  OWNER_USER,
  ensureOwnerSession,
  loginUser,
  waitForAppShell
} from './helpers.js'

const relayUp = async () => {
  try {
    const response = await fetch('http://127.0.0.1:6001/up')
    return response.ok
  } catch {
    return false
  }
}

const readThemePreference = (page, roomId) => page.evaluate((id) => {
  const context = document.querySelector('surface-host')?._resolvedClientContext
  return context?.preferences?.get?.(`room:theme:${id}`) ?? null
}, roomId)

test('a room chat theme syncs live across two devices and persists after reload @realtime @chat', async ({ page, browser }) => {
  test.skip(process.env.ATOLL_E2E_REALTIME !== '1' || !(await relayUp()),
    'Realtime specs need ATOLL_E2E_REALTIME=1 and the Sockudo relay (scripts/start-e2e-sockudo.sh)')
  test.setTimeout(180_000)

  await ensureOwnerSession(page)

  // Create a room on the first device and select a non-default theme.
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Theme Sync Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Theme Sync Room')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  await page.locator('[data-action="room-settings"]').click()
  const settings = page.getByRole('dialog', { name: 'Room settings' })
  await expect(settings).toBeVisible()
  await settings.locator('[data-room-page="customize"]').click()
  const customize = page.locator('chat-room-settings-modal .room-subpage-layer')
  await customize.locator('[data-theme-id="ocean"]').click()
  await expect(page.locator('chat-detail-view .chat-detail-view')).toHaveAttribute('data-chat-theme', 'ocean')
  await customize.getByRole('button', { name: 'Back' }).click()
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(settings).toHaveCount(0)

  // A second device signed in as the same user receives the encrypted
  // room:theme preference over the realtime preference.updated event.
  const secondContext = await browser.newContext()
  const secondPage = await secondContext.newPage()
  try {
    await loginUser(secondPage, OWNER_USER.username, OWNER_USER.password)
    await waitForAppShell(secondPage)
    await expect.poll(() => readThemePreference(secondPage, roomId), { timeout: 30_000 }).toBe('ocean')

    // Opening the room applies the synced theme, and a reload restores it.
    await secondPage.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
    await waitForAppShell(secondPage)
    const detail = secondPage.locator('chat-detail-view .chat-detail-view')
    await expect(detail).toHaveAttribute('data-chat-theme', 'ocean', { timeout: 15_000 })
    await secondPage.reload()
    await waitForAppShell(secondPage)
    await expect(detail).toHaveAttribute('data-chat-theme', 'ocean', { timeout: 15_000 })
  } finally {
    await secondContext.close()
  }
})
