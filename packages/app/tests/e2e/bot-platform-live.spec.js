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

const openRoomFromList = async (page, roomName) => {
  await clickRail(page, 'core.chat')
  const row = page.locator('chat-room-list button', { hasText: roomName })
  await expect(row).toBeVisible({ timeout: 20_000 })
  await row.click()
  await expect(page.locator('chat-room-header h2')).toHaveText(roomName, { timeout: 20_000 })
}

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
  const roomName = 'Bot Live Room'
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(roomName)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  await clickRail(page, 'core.bots')
  await expect(page.locator('bots-list-view')).toBeVisible()
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()

  const name = `Live 8-Ball ${Date.now()}`
  await builder.locator('.app-builder__input').fill('magic 8 ball')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__draft-title')).toContainText('Magic 8-Ball', { timeout: 20_000 })
  await builder.locator('.app-builder__input').fill(name)
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__review')).toBeVisible({ timeout: 20_000 })
  await expect(builder.locator('.app-builder__preview-card .magic-8-ball')).toBeVisible({ timeout: 20_000 })
  await expect(builder.locator('.app-builder__preview-card')).toContainText('Ask the Magic 8-Ball')
  await builder.getByRole('button', { name: 'Approve and create app' }).click()
  const doneCard = builder.locator('.app-builder__row--assistant').filter({ hasText: `${name} is ready.` })
  await expect(doneCard).toBeVisible({ timeout: 60_000 })
  await doneCard.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(builder).toHaveCount(0)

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

  await openRoomFromList(page, roomName)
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
  await expect(grantsModal.locator('.bots-grants__status')).toContainText('App permissions saved.')
  await page.locator('chat-room-settings-modal .room-subpage-layer').getByRole('button', { name: 'Back' }).click()
  await expect(grantsModal).toHaveCount(0)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toHaveCount(0)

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

test('owner builds keyword-alert, grants MLS content, receives decrypted reply and revokes through live UI @chat @slow', async ({ page }) => {
  test.setTimeout(150_000)
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page, {
    allow: [
      (response) => response.url().includes('/api/v1/rooms/default/'),
      (response) => response.status() === 401 && (
        response.url().includes('/api/v1/users/me/operator-bots') ||
        /\/api\/v1\/rooms\/[^/]+\/bots$/.test(response.url())
      ),
      (response) => response.status() === 404 && response.url().includes('/api/v1/users/me/encryption-key'),
      (response) => response.status() === 404 && /\/api\/v1\/surfaces\/[^/]+\/state$/.test(response.url()),
      (response) => [404, 409].includes(response.status()) && /\/api\/v1\/rooms\/[^/]+\/pending-adds\/[^/]+\/consume$/.test(response.url())
    ]
  })

  const createRoomButton = page.locator('[data-action="create-room"]').first()
  const createRoomDialog = page.locator('chat-room-create ui-modal [role="dialog"]')
  await expect(createRoomButton).toBeVisible()
  await createRoomButton.click()
  try {
    await expect(createRoomDialog).toBeVisible({ timeout: 4_000 })
  } catch {
    await createRoomButton.click()
    await expect(createRoomDialog).toBeVisible({ timeout: 15_000 })
  }
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  const roomName = `Keyword MLS ${Date.now()}`
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(roomName)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  await clickRail(page, 'core.bots')
  await expect(page.locator('bots-list-view')).toBeVisible()
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()

  const suffix = String(Date.now())
  const keyword = `ProjectX${suffix}`
  const replyText = `Live keyword alert ${suffix}`
  const name = `Live Keyword Alert ${suffix}`
  await builder.locator('.app-builder__input').fill('keyword alert')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('[data-slot-field="keyword"]')).toBeVisible({ timeout: 20_000 })
  await builder.locator('[data-slot-field="keyword"]').fill(keyword)
  await builder.locator('[data-slot-field="reply"]').fill(replyText)
  await builder.locator('[data-action="continue-options"]').click()
  await expect(builder.locator('.app-builder__draft-title')).toContainText('Keyword Alert', { timeout: 20_000 })
  await expect(builder.locator('.app-builder__input')).toHaveValue('Keyword Alert')
  await builder.locator('.app-builder__input').fill(name)
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__review')).toBeVisible({ timeout: 20_000 })
  await builder.getByRole('button', { name: 'Approve and create app' }).click()
  const doneCard = builder.locator('.app-builder__row--assistant').filter({ hasText: `${name} is ready.` })
  await expect(doneCard).toBeVisible({ timeout: 60_000 })
  await doneCard.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(builder).toHaveCount(0)

  const auth = await pageAuth(page)
  const capsules = await (await fetch(`${BASE_URL}/api/v1/capsules`, { headers: auth })).json()
  const capsule = capsules.find((entry) => entry.name === name)
  expect(capsule).toBeTruthy()
  expect(capsule.active_version).toBe('1.0.0')
  const botId = capsule.bot_id
  expect(botId).toBeTruthy()

  await openRoomFromList(page, roomName)
  await page.locator('chat-room-header [data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  const settings = page.locator('chat-room-settings-modal')
  await settings.locator('[data-action="open-room-bots"]').click()
  const grantsModal = page.locator('bots-room-grants-modal')
  await expect(grantsModal).toBeVisible()
  await expect(grantsModal.locator('select.c-input').first()).toBeVisible()
  await grantsModal.locator('select.c-input').first().selectOption(capsule.id)
  await grantsModal.locator('input[data-capability="read_content"]').check()
  await grantsModal.locator('input[data-capability="post_message"]').check()
  await grantsModal.locator('[data-action="grant-room-bot"]').click()
  await expect(grantsModal.locator('.bots-grants__status')).toContainText('App encryption synced.', {
    timeout: 60_000
  })

  await expect.poll(async () => {
    const headers = await pageAuth(page)
    const res = await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(roomId)}/bots/${encodeURIComponent(botId)}`, { headers })
    if (!res.ok) return null
    const body = await res.json()
    return body.mls_state ?? body.mlsState ?? null
  }, { timeout: 30_000 }).toBe('joined')

  await page.locator('chat-room-settings-modal .room-subpage-layer').getByRole('button', { name: 'Back' }).click()
  await expect(grantsModal).toHaveCount(0)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toHaveCount(0)

  const messageList = async () => {
    const headers = await pageAuth(page)
    const body = await (await fetch(`${BASE_URL}/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, { headers })).json()
    return Array.isArray(body) ? body : (body.messages ?? [])
  }
  const awaitMessage = async (predicate, timeout = 20_000) => {
    let match = null
    await expect.poll(async () => {
      match = [...await messageList()].reverse().find(predicate) ?? null
      return Boolean(match)
    }, { timeout }).toBe(true)
    return match
  }
  const isBotMessage = (message) =>
    (message.sender_type ?? message.senderType) === 'bot' &&
    (message.bot_id ?? message.botId) === botId
  const messageId = (message) => message.id ?? message.message_id
  const botMessages = async () => (await messageList()).filter(isBotMessage)
  const awaitNewHumanMessage = async (knownIds, timeout = 20_000) => {
    let found = null
    await expect.poll(async () => {
      found = (await messageList()).find((message) =>
        !knownIds.has(messageId(message)) && !isBotMessage(message)
      ) ?? null
      return Boolean(found)
    }, { timeout }).toBe(true)
    return found
  }

  const composer = page.locator('chat-composer-bar textarea')
  const sendButton = page.locator('chat-composer-bar [data-testid="send"]')
  await expect(composer).toBeVisible()
  const triggerText = `please mention ${keyword} now`
  await composer.fill(triggerText)
  await sendButton.click()
  await expect(page.locator('chat-thread-view .chat-msg--own')).toContainText(triggerText, { timeout: 20_000 })

  const trigger = await awaitMessage((message) =>
    (message.sender_type ?? message.senderType) !== 'bot' &&
    Boolean(message.id ?? message.message_id)
  )
  const triggerId = trigger.id ?? trigger.message_id
  expect(triggerId).toBeTruthy()
  expect(trigger.ciphertext ?? '').not.toContain(keyword)
  expect(trigger.ciphertext ?? '').not.toContain(triggerText)

  const botReply = await awaitMessage(isBotMessage, 30_000)
  expect(botReply.reply_to ?? botReply.replyTo).toBe(triggerId)
  expect(botReply.ciphertext ?? '').not.toContain(replyText)
  expect(botReply.ciphertext ?? '').not.toContain(keyword)

  // Neither stored messages nor sync events expose the bot plaintext.
  const serverMessages = await messageList()
  expect(serverMessages.some((message) => JSON.stringify(message).includes(replyText))).toBe(false)
  expect(serverMessages.some((message) => JSON.stringify(message).includes(keyword))).toBe(false)
  const sync = await page.evaluate(async (headers) => (
    await fetch('/api/v1/users/me/sync?since_seq=0', { headers })
  ).json(), await pageAuth(page))
  expect(JSON.stringify(sync)).not.toContain(replyText)
  expect(JSON.stringify(sync)).not.toContain(keyword)

  await page.reload()
  await waitForAppShell(page)
  const replyBubble = page.locator('chat-thread-view .chat-msg', { hasText: replyText })
  await expect(replyBubble).toBeVisible({ timeout: 30_000 })
  await expect(replyBubble.locator(`[data-reply-quote="${triggerId}"]`)).toContainText(triggerText)
  await expect(page.locator('chat-thread-view .chat-msg--own', { hasText: triggerText }))
    .toBeVisible({ timeout: 10_000 })

  // Literal matching stays case-sensitive in the live browser flow.
  const lowerText = `lowercase ${keyword.toLowerCase()} should not match`
  const beforeLowerIds = new Set((await messageList()).map(messageId))
  await composer.fill(lowerText)
  await sendButton.click()
  await expect(page.locator('chat-thread-view .chat-msg--own', { hasText: lowerText })).toBeVisible({ timeout: 20_000 })
  await awaitNewHumanMessage(beforeLowerIds)
  await page.waitForTimeout(2_500)
  expect(await botMessages()).toHaveLength(1)

  // Revocation through the room UI stops further MLS content replies.
  await page.locator('chat-room-header [data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await settings.locator('[data-action="open-room-bots"]').click()
  await expect(grantsModal).toBeVisible()
  const grantCard = grantsModal.locator('.bots-grants__card').filter({ hasText: name })
  await expect(grantCard.locator('p.bots-grants__summary').first()).toContainText('App encryption synced.')
  await grantCard.locator('[data-action="revoke-room-grant"]').click()
  await expect(grantsModal.locator('.bots-grants__status')).toContainText('App removed from room.', {
    timeout: 20_000
  })
  await page.locator('chat-room-settings-modal .room-subpage-layer').getByRole('button', { name: 'Back' }).click()
  await expect(grantsModal).toHaveCount(0)
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toHaveCount(0)

  const afterRevokeText = `after revoke ${keyword}`
  const beforeRevokeIds = new Set((await messageList()).map(messageId))
  await composer.fill(afterRevokeText)
  await sendButton.click()
  await expect(page.locator('chat-thread-view .chat-msg--own', { hasText: afterRevokeText })).toBeVisible({ timeout: 20_000 })
  await awaitNewHumanMessage(beforeRevokeIds)
  await page.waitForTimeout(2_500)
  expect(await botMessages()).toHaveLength(1)
  guard.assertClean()
})
