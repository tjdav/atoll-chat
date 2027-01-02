import { expect, test } from '@playwright/test'
import { auditIconContrast } from './helpers/icon-contrast.js'
import { openApp } from './helpers/open-app.js'
import { seedMessageAttachments } from './helpers/seed-media.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZ9cWQAAAABJRU5ErkJggg==',
  'base64'
)

const wavBuffer = (seconds = 1) => {
  const sampleRate = 8000
  const samples = Math.round(sampleRate * seconds)
  const data = Buffer.alloc(samples * 2)
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE(Math.round(Math.sin(index / 8) * 12000), index * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const setTheme = async (page, theme) => {
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value
    document.documentElement.style.colorScheme = value
  }, theme)
  await page.waitForTimeout(80)
}

const auditThemes = async (page, label) => {
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme)
    const failures = await auditIconContrast(page)
    expect(failures, `${label} [${theme}]:\n${JSON.stringify(failures, null, 2)}`).toEqual([])
  }
}

const createRoom = async (page, name) => {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-thread-view')).toBeVisible()
}

test('app shell, chat and settings icons meet contrast @a11y @responsive', async ({ page }) => {
  test.slow()
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await openApp(page, '/app/')
  await page.locator('rail-host .rail-host').waitFor()
  await auditThemes(page, 'app shell')

  await createRoom(page, 'Contrast Room')
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Contrast check message')
  await composer.press('Enter')
  const message = page.locator('.chat-msg', { hasText: 'Contrast check message' })
  await expect(message).toBeVisible()
  await message.hover()
  await message.locator('[data-action="react-msg"]').click()
  const quick = page.locator('chat-quick-reactions')
  await expect(quick).toBeVisible()
  await quick.locator('[data-action="quick-reaction"]', { hasText: '👍' }).click()
  await message.hover()
  await auditThemes(page, 'chat thread')

  // Message action menu is a floating surface with its own icons.
  await message.locator('[data-action="message-menu"]').click()
  const menu = page.locator('ui-menu[role="menu"]').last()
  await expect(menu).toBeVisible()
  await auditThemes(page, 'message menu')
  await page.keyboard.press('Escape')

  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()
  await expect(page.locator('settings-nav-list')).not.toContainText('{{')
  await auditThemes(page, 'settings')

  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=notifications')
  await expect(page.locator('settings-detail-view')).toBeVisible()
  await auditThemes(page, 'settings notifications')
})

test('media grid, viewer and player icons meet contrast @a11y @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await auditThemes(page, 'media grid')

  await seedMessageAttachments(page, [
    { name: 'contrast-photo.png', mimeType: 'image/png', buffer: TINY_PNG },
    { name: 'contrast-audio.wav', mimeType: 'audio/wav', buffer: wavBuffer(10) },
    { name: 'contrast-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('contrast document') }
  ])
  await page.locator('media-grid-view button.media-tile[data-kind="photo"]').click()
  await expect(page.locator('media-viewer-panel .media-viewer')).toBeVisible()
  await auditThemes(page, 'media viewer photo')

  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await page.locator('media-grid-view button.media-tile[data-kind="audio"]').click()
  await expect(page.locator('curation-media-viewer ui-media-player.media-viewer__audio-player .ui-player')).toBeVisible()
  await auditThemes(page, 'media viewer audio player')

  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await page.locator('media-grid-view button.media-tile[data-kind="document"]').click()
  await expect(page.locator('media-viewer-panel curation-document-detail')).toBeVisible()
  await auditThemes(page, 'media document detail')
})

test('incoming call, in-call and hangout icons meet contrast @calls @a11y @responsive', async ({ page }, testInfo) => {
  test.slow()
  const isMobile = testInfo.project.name === 'mobile'

  // Incoming call is an always-dark overlay regardless of app theme.
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').waitFor()
  await page.evaluate(() => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    return ctx.call.receiveIncoming({
      callId: 'call-contrast',
      roomId: 'room-contrast',
      roomName: 'Contrast Room',
      callerName: 'Alice Morgan',
      callerUserId: 'u-alice',
      mode: 'voice',
      roomMemberCount: 4
    })
  })
  await expect(page.locator('calls-incoming [role="dialog"]')).toBeVisible()
  await auditThemes(page, 'incoming call')
  await page.locator('calls-incoming [data-testid="decline"]').click()
  await expect(page.locator('calls-incoming')).toHaveCount(0)

  // Hangout strip bar and expanded dark stage.
  await createRoom(page, 'Hangout Contrast')
  await page.locator('[data-action="open-sessions"]').click()
  await expect(page.locator('hangouts-list-view')).toBeVisible()
  await page.locator('hangouts-list-view [data-action="create-hangout"]').click()
  await expect(page.locator('hangouts-create-modal ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('hangouts-create-modal input[name="name"]').fill('Contrast Session')
  await page.locator('hangouts-create-modal [data-modal-confirm]').click()
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()
  await auditThemes(page, 'hangout session bar')
  await page.locator('hangouts-strip-banner [data-action="expand-session"]').click()
  await expect(page.locator('hangouts-full-view')).toBeVisible()
  await expect(page.locator('hangouts-full-view .session-full')).toBeVisible()
  await auditThemes(page, 'hangout full view')
  await page.locator('hangouts-full-view [data-action="minimize-session"]').click()
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()

  // Active call surface.
  await page.route(/\/api\/v1\/rooms\/[^/]+\/calls\/[^/]+\/join$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ call_id: 'call-active', participants: [] })
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/sessions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sessions: [] })
  }))
  if (isMobile) {
    const backBtn = page.locator('[data-action="mobile-back"]')
    if (await backBtn.isVisible()) await backBtn.click()
    await page.locator('[data-action="rail-more"]').click()
    await page.locator('[data-rail-id="core.calls"]').click()
    await expect(page.locator('calls-history-view')).toBeVisible()
    await page.locator('[data-action="start-call"]').click()
  } else {
    await page.locator('[data-action="room-voice-call"]').click()
  }
  const callDialog = page.getByRole('dialog', { name: 'Start a call' })
  await expect(callDialog).toBeVisible()
  await callDialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('calls-in-call-view [data-call-state="active"]')).toBeVisible()
  await auditThemes(page, 'active call')
})

test('admin console icons meet contrast @admin @a11y @responsive', async ({ page }) => {
  test.slow()
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-admin', is_owner: true })
  }))
  await page.route('**/api/v1/admin/config', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      moderation_mode: 'discord',
      altcha_enabled: true,
      safety_number_mode: 'block',
      push_enabled: false
    })
  }))
  await page.route('**/api/v1/admin/limits', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      file_size_bytes: 52428800,
      room_size: 100,
      rooms_per_user: 50,
      devices_per_user: 10,
      keypackages_per_device: 20,
      message_size_bytes: 16384,
      attachment_retention_days: 0,
      call_max_participants: 8,
      reactions_per_message: 50,
      room_metadata_bytes: 16384,
      edit_window_seconds: 900,
      server_hard_max: {
        file_size_bytes: 104857600,
        room_size: 200,
        rooms_per_user: 100,
        devices_per_user: 20,
        keypackages_per_device: 40,
        message_size_bytes: 32768,
        attachment_retention_days: 365,
        call_max_participants: 20,
        reactions_per_message: 100,
        room_metadata_bytes: 32768,
        edit_window_seconds: 3600
      }
    })
  }))
  await page.route(/\/api\/v1\/admin\/invites(?:\/[^/]+)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      invites: [
        { id: 'inv-123456789', code: 'ALPHA123', max_uses: 5, current_uses: 2, expires_at: '2030-01-02T12:00:00Z', revoked_at: null, created_at: '2026-01-01T00:00:00Z' }
      ]
    })
  }))
  await page.route('**/api/v1/admin/audit', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      entries: [
        {
          id: 'entry-123456789',
          actor_id: 'abcdef1234567890',
          action: 'config.update',
          target_type: 'server_config',
          target_id: 'moderation_mode',
          metadata: { key: 'moderation_mode', value: 'discord' },
          created_at: '2026-12-26T10:00:00Z'
        }
      ],
      next_before: null
    })
  }))
  await page.route('**/api/v1/admin/key-transparency', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      enabled: true,
      tree_size: 1234,
      oldest_leaf_added_at: '2026-01-01T00:00:00Z',
      newest_leaf_added_at: '2026-12-26T12:00:00Z'
    })
  }))

  const sections = [
    ['config', 'Instance configuration'],
    ['limits', 'Limits'],
    ['invites', 'Invites'],
    ['audit', 'Audit log']
  ]
  for (const [section, heading] of sections) {
    await openApp(page, `/app/?rail=core.admin&list=admin&detail=admin-section&id=${section}`)
    await expect(page.locator('admin-detail .ui-panel__heading')).toHaveText(heading)
    await auditThemes(page, `admin ${section}`)
  }
})
