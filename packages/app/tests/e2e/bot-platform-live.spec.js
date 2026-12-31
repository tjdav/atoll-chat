import { expect, test } from '@playwright/test'
import {
  attachStrictApiGuard,
  BASE_URL,
  clickRail,
  ensureOwnerSession,
  pageAuth,
  waitForAppShell
} from './helpers.js'

test.skip(process.env.ATOLL_E2E_BOTS !== '1', 'set ATOLL_E2E_BOTS=1 to run live bot platform E2E')

test('owner builds, activates, grants and invokes Magic 8-Ball through live engine and runtime @chat @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page, {
    allow: [
      (response) => response.url().includes('/api/v1/rooms/default/'),
      (response) => response.status() === 401 && (
        response.url().includes('/api/v1/users/me/operator-bots') ||
        /\/api\/v1\/rooms\/[^/]+\/bots$/.test(response.url())
      ),
      (response) => response.status() === 404 && response.url().includes('/api/v1/users/me/encryption-key'),
      (response) => response.status() === 404 && /\/api\/v1\/surfaces\/[^/]+\/state$/.test(response.url())
    ]
  })

  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Bot Live Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  await clickRail(page, 'core.bots')
  await expect(page.locator('bots-list-view')).toBeVisible()
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-builder-modal')
  await expect(builder).toBeVisible()

  await builder.locator('textarea').first().fill('magic 8 ball')
  await builder.getByRole('button', { name: 'Match recipe' }).click()
  await expect(builder.locator('.bots-builder__status').first()).toContainText('Match complete.', { timeout: 20_000 })
  await expect(builder.locator('.bots-builder__section').filter({ hasText: 'Recipe match' })).toContainText('Magic 8-Ball')

  await builder.getByRole('button', { name: 'Compose', exact: true }).click()
  await expect(builder.locator('.bots-builder__status').first()).toContainText('Composition prepared.', { timeout: 20_000 })
  await builder.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(builder.locator('.bots-builder__status').first()).toContainText('Preview ready.', { timeout: 20_000 })
  await builder.locator('[data-action="preview-builder-ui"]').click()
  await expect(builder.locator('.bots-builder__ui-preview .magic-8-ball')).toBeVisible({ timeout: 20_000 })
  await expect(builder.locator('.bots-builder__ui-preview')).toContainText('Ask the Magic 8-Ball')

  const name = `Live 8-Ball ${Date.now()}`
  await builder.getByLabel('Capsule name').fill(name)
  await builder.getByLabel('I approve this composition and its capability list').check()
  await builder.getByRole('button', { name: 'Deploy Capsule' }).click()
  await expect(builder).toHaveCount(0, { timeout: 60_000 })

  const auth = await pageAuth(page)
  const capsules = await (await fetch(`${BASE_URL}/api/v1/capsules`, { headers: auth })).json()
  const capsule = capsules.find((entry) => entry.name === name)
  expect(capsule).toBeTruthy()
  expect(capsule.status).toBe('active')
  expect(capsule.active_version).toBe('1.0.0')
  expect(capsule.bot_id).toBeTruthy()
  const bot = await (await fetch(`${BASE_URL}/api/v1/bots/${encodeURIComponent(capsule.bot_id)}`, { headers: auth })).json()
  expect(bot.surfaces.some((surface) => surface.id === 'main')).toBe(true)
  expect(bot.keyBundle?.botCommandPubkey ?? bot.key_bundle?.bot_command_pubkey).toBeTruthy()

  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}`)
  await waitForAppShell(page)
  await page.locator('chat-room-header [data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  const settings = page.locator('chat-room-settings-modal')
  await settings.locator('[data-action="open-room-bots"]').click()
  const grantsModal = page.locator('bots-room-grants-modal')
  await expect(grantsModal).toBeVisible()
  const readCommands = grantsModal.locator('input[data-capability="read_commands"]')
  await expect(readCommands).toBeVisible()
  await readCommands.check()
  await grantsModal.locator('[data-action="grant-room-bot"]').click()
  await expect(grantsModal.locator('.bots-grants__status')).toContainText('Room bot grant updated.')
  await page.locator('chat-room-settings-modal .room-subpage-layer').getByRole('button', { name: 'Back' }).click()
  await expect(grantsModal).toHaveCount(0)

  await page.reload()
  await waitForAppShell(page)
  const capsulesButton = page.locator('chat-room-header [data-action="open-capsule-surfaces"]')
  await expect(capsulesButton).toBeVisible({ timeout: 15_000 })
  await capsulesButton.click()
  const surfacesModal = page.locator('bots-capsule-surfaces-modal')
  await expect(surfacesModal).toBeVisible()
  await surfacesModal.locator('button[data-surface-id="main"]').click()
  const surfaceHost = surfacesModal.locator('capsule-surface-host')
  await expect(surfaceHost.locator('.magic-8-ball')).toBeVisible({ timeout: 20_000 })
  await expect(surfaceHost.locator('.magic-8-ball')).toContainText('Ask the Magic 8-Ball')
  await expect(surfaceHost.locator('ui-button button')).toHaveText('Ask')

  await surfaceHost.locator('ui-button button').click()
  await expect(surfacesModal.locator('.bots-capsules__status')).toContainText(
    'Magic 8-Ball says: It is certain.',
    { timeout: 25_000 }
  )
  guard.assertClean()
})
