import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'

test('chat list shows loading placeholders before cached or remote rooms arrive @chat', async ({ page }) => {
  let releaseRooms
  const roomsGate = new Promise((resolve) => { releaseRooms = resolve })
  await page.route(/\/api\/v1\/rooms$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    await roomsGate
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rooms: [{ id: 'room-loading-placeholder', current_user_role: 'member' }]
      })
    })
  })

  await openApp(page, '/app/')
  const loading = page.locator('chat-room-list .chat-rooms__loading')
  const empty = page.locator('chat-room-list util-empty-state[slot="empty"]')
  await expect(loading).toBeVisible()
  await expect(loading).toContainText('Loading chats…')
  await expect(loading.locator('.chat-rooms__skeleton-row')).toHaveCount(6)
  await expect(loading.locator('ui-skeleton').first()).toBeVisible()
  await expect(empty).toBeHidden()
  const animationName = await loading.locator('ui-skeleton .ui-skeleton').first()
    .evaluate((el) => getComputedStyle(el).animationName)
  expect(animationName).toBe('none')

  releaseRooms()
  await expect(loading).toBeHidden()
  await expect(page.locator('chat-room-list')).toContainText('Room')
  await expect(empty).toBeHidden()
})

test('room header and thread show decrypting placeholders until history resolves @chat', async ({ page }) => {
  let releaseMessages
  const messagesGate = new Promise((resolve) => { releaseMessages = resolve })
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rooms: [{ id: 'room-waiting-placeholder', current_user_role: 'member' }]
      })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-waiting-placeholder\/messages(\?.*)?$/, async (route) => {
    await messagesGate
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ messages: [], has_more: false })
    })
  })

  await openApp(page, '/app/?rail=core.chat&list=chats&detail=chat&id=room-waiting-placeholder')
  const header = page.locator('chat-room-header')
  await expect(header).toHaveAttribute('loading', '')
  await expect(header.locator('.chat-room-header__title-skeleton')).toBeVisible()
  const threadLoading = page.locator('chat-thread-view .chat-thread__loading')
  await expect(threadLoading).toBeVisible()
  await expect(threadLoading).toContainText('Decrypting messages…')
  await expect(threadLoading.locator('.chat-thread__skeleton-row')).toHaveCount(4)
  await expect(page.locator('chat-thread-view .chat-thread__content')).toHaveAttribute('aria-busy', 'true')

  releaseMessages()
  await expect(threadLoading).toHaveCount(0)
  await expect(page.locator('chat-thread-view util-empty-state')).toContainText('This is the beginning of the room.')
  await expect(page.locator('chat-thread-view .chat-thread__content')).not.toHaveAttribute('aria-busy', 'true')
})
