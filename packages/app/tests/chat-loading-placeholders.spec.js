import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'

const expectVisuallyHidden = async (locator) => {
  const metrics = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return {
      width: rect.width,
      height: rect.height,
      position: style.position,
      clipPath: style.clipPath,
      whiteSpace: style.whiteSpace
    }
  })
  expect(metrics.position).toBe('absolute')
  expect(metrics.width).toBeLessThanOrEqual(1)
  expect(metrics.height).toBeLessThanOrEqual(1)
  expect(metrics.clipPath).toContain('inset(50%)')
  expect(metrics.whiteSpace).toBe('nowrap')
}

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
  const loadingLabel = loading.locator('.chat-rooms__loading-label')
  await expect(loadingLabel).toHaveText('Loading chats…')
  await expectVisuallyHidden(loadingLabel)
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

test('thread shows decrypting placeholders until history resolves @chat', async ({ page }) => {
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

  await openApp(page, '/app/')
  await expect(page.locator('chat-room-list li.chat-rooms__item')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => (
    Boolean(document.querySelector('surface-host')?._resolvedClientContext?.chat)
  ))).toBe(true)
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    // Keep the room in its loading state while the gated history request is in flight.
    ctx.chat.isRoomSyncing = () => true
    ctx.router.navigate({
      rail: 'core.chat',
      list: 'chats',
      detail: 'chat',
      id: 'room-waiting-placeholder'
    })
  })
  const threadLoading = page.locator('chat-thread-view .chat-thread__loading')
  await expect(threadLoading).toBeVisible()
  const threadLoadingLabel = threadLoading.locator('.chat-thread__loading-status')
  await expect(threadLoadingLabel).toHaveText('Decrypting messages…')
  await expectVisuallyHidden(threadLoadingLabel)
  await expect(threadLoading.locator('.chat-thread__skeleton-row')).toHaveCount(4)
  await expect(page.locator('chat-thread-view .chat-thread__content')).toHaveAttribute('aria-busy', 'true')

  releaseMessages()
  await expect(threadLoading).toHaveCount(0)
  await expect(page.locator('chat-thread-view util-empty-state')).toContainText('This is the beginning of the room.')
  await expect(page.locator('chat-thread-view .chat-thread__content')).not.toHaveAttribute('aria-busy', 'true')
})

test('slot-host reuses mounted filler elements across route changes @chat', async ({ page }) => {
  await openApp(page, '/app/')
  const bannerFiller = page.locator('slot-host[name="chat.roomBanner"] > *').first()
  await expect(bannerFiller).toHaveCount(1)
  await bannerFiller.evaluate((el) => { el.dataset.reused = 'yes' })

  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Stable Slot Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0)
  await expect(page.locator('chat-room-header h2')).toHaveText('Stable Slot Room')
  await expect(page.locator('slot-host[name="chat.roomBanner"] > [data-reused="yes"]')).toHaveCount(1)
})
