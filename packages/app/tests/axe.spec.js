import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'
import { seedMessageAttachments } from './helpers/seed-media.js'

const audit = async (page, name, { disableRules = [] } = {}) => {
  let builder = new AxeBuilder({ page })
  if (disableRules.length) builder = builder.disableRules(disableRules)
  const results = await builder.analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, `${name}:\n${violations.join('\n')}`).toEqual([])
}

test('app shell has no axe violations @a11y @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('rail-host .rail-host').waitFor()
  await audit(page, 'app shell')

  // The notification banner is part of the shell surface.
  await page.evaluate(() => {
    const banner = document.createElement('notification-banner')
    banner.id = 'axe-banner'
    banner.setAttribute('title', 'New message')
    banner.setAttribute('body', 'Hello there')
    banner.setAttribute('category', 'mention')
    banner.setAttribute('notification-id', 'axe-banner')
    banner.setAttribute('dismiss-label', 'Dismiss')
    ;(document.querySelector('notification-host') ?? document.body).appendChild(banner)
  })
  await page.locator('#axe-banner').waitFor({ state: 'attached' })
  await audit(page, 'notification banner')
  await page.evaluate(() => document.getElementById('axe-banner')?.remove())
})

test('auth pages have no axe violations @a11y @responsive', async ({ page }) => {
  // The auth-ready marker is set after the field primitives hydrate.
  await page.goto('/register/')
  await page.locator('app-auth-register').waitFor()
  await page.locator('[data-auth-ready="true"]').waitFor()
  await audit(page, 'register')

  await page.goto('/recover/')
  await page.locator('app-auth-recover').waitFor()
  await page.locator('[data-auth-ready="true"]').waitFor()
  await audit(page, 'recover')
})

test('chat thread and settings have no axe violations @a11y @responsive', async ({ page }) => {
  test.slow()
  await openApp(page, '/app/')
  await page.locator('rail-host .rail-host').waitFor()
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Axe Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0)
  await expect(page.locator('chat-room-header h2')).toHaveText('Axe Room')
  // A new room shows the shared empty state.
  await expect(page.locator('chat-thread-view util-empty-state')).toContainText('This is the beginning of the room.')
  await audit(page, 'empty thread')

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Accessible message')
  await composer.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'Accessible message' })).toBeVisible()
  await composer.fill('**Accessible** `markdown` [link](https://example.com)')
  await composer.press('Enter')
  await expect(page.locator('chat-message-body strong', { hasText: 'Accessible' })).toBeVisible()
  await expect(page.locator('chat-composer-bar')).not.toContainText('{{')
  await expect(page.locator('chat-composer-bar textarea')).toHaveAttribute('placeholder', 'Message…')

  // Edit history is another overlay batch.
  await page.locator('.chat-msg').last().locator('[data-action="message-menu"]').click()
  await page.locator('ui-menu[role="menu"]').last().getByRole('menuitem', { name: 'Edit' }).click()
  await composer.fill('Accessible edited')
  await composer.press('Enter')
  await page.locator('.chat-msg', { hasText: 'Accessible edited' }).last().locator('[data-action="message-menu"]').click()
  await page.locator('ui-menu[role="menu"]').last().getByRole('menuitem', { name: 'Show original' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit history' })).toBeVisible()
  await audit(page, 'edit history')
  await page.locator('chat-edit-history-modal [data-modal-confirm]').click()

  // The emoji picker is a floating surface; audit it while open.
  await page.locator('chat-composer-bar [data-action="emoji"]').click()
  await expect(page.locator('chat-emoji-picker emoji-picker')).toBeVisible({ timeout: 15_000 })
  await audit(page, 'emoji picker')

  await page.locator('chat-emoji-picker [data-tab="stickers"]').click()
  await expect(page.locator('chat-emoji-picker .sticker-cell').first()).toBeVisible()
  await audit(page, 'sticker picker')
  await page.keyboard.press('Escape')

  // The message context menu is a floating role=menu surface.
  await page.locator('.chat-msg').last().click({ button: 'right' })
  await expect(page.locator('ui-menu[role="menu"]').last()).toBeVisible()
  // Floating popups live outside the page landmarks by design; the menu
  // itself carries role=menu, so only the page-level 'region' rule is skipped.
  await audit(page, 'message menu', { disableRules: ['region'] })

  // The per-message reactions picker is another floating picker.
  await page.locator('ui-menu[role="menu"]').last().getByRole('menuitem', { name: 'React' }).click()
  await expect(page.locator('chat-emoji-picker emoji-picker')).toBeVisible({ timeout: 15_000 })
  await audit(page, 'reactions picker')
  await page.keyboard.press('Escape')
  await expect(page.locator('chat-emoji-picker')).toHaveCount(0)

  // The smile button opens the quick reactions menu before adding a reaction.
  await page.locator('.chat-msg').last().locator('[data-action="react-msg"]').click()
  const quickMenu = page.locator('chat-quick-reactions')
  await expect(quickMenu).toBeVisible()
  await audit(page, 'quick reactions', { disableRules: ['region'] })
  await quickMenu.locator('[data-action="quick-reaction"]', { hasText: '👍' }).click()

  // The who-reacted surface opened from a floating reaction badge.
  const reactionBadge = page.locator('.chat-msg').last().locator('[data-reaction-badge]')
  await expect(reactionBadge).toBeVisible()
  await reactionBadge.click()
  await expect(page.locator('chat-reaction-details')).toBeVisible()
  await audit(page, 'reaction details', { disableRules: ['region'] })
  await page.keyboard.press('Escape')
  await expect(page.locator('chat-reaction-details')).toHaveCount(0)
  await audit(page, 'chat thread')

  // A session token makes the devices modal hit its (gated) endpoint.
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()

  await page.locator('[data-action="edit-display-name"]').click()
  const profileSubpage = page.getByRole('region', { name: 'Profile' })
  await expect(profileSubpage).toBeVisible()
  await expect(page.locator('profile-edit-view ui-modal[role="dialog"]')).toHaveCount(0)
  await audit(page, 'profile edit')
  await page.keyboard.press('Escape')
  await expect(profileSubpage).toHaveCount(0)
  await expect(page).toHaveURL(/id=account/)

  await expect(page.locator('settings-nav-list')).not.toContainText('{{')
  await audit(page, 'settings')

  // The linked-device list shows skeleton rows while its request is in flight.
  let releaseDevices
  const devicesGate = new Promise((resolve) => { releaseDevices = resolve })
  await page.route('**/api/v1/users/me/devices', async (route) => {
    await devicesGate
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ devices: [] }) })
  })
  await page.locator('[data-action="open-devices"]').click()
  const devicesSubpage = page.getByRole('region', { name: 'Linked devices' })
  await expect(devicesSubpage).toBeVisible()
  await expect(page.locator('settings-devices-modal ui-modal[role="dialog"]')).toHaveCount(0)
  await expect(devicesSubpage.locator('ui-skeleton').first()).toBeVisible()
  await audit(page, 'devices loading')
  releaseDevices()
  await expect(devicesSubpage.locator('ui-skeleton').first()).toBeHidden()
  await devicesSubpage.getByRole('button', { name: 'Done' }).click()
  await expect(devicesSubpage).toHaveCount(0)
})

test('curation and calls surfaces have no axe violations @a11y @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view')).toContainText('0 media items')
  await expect(page.locator('media-grid-view')).not.toContainText('{{')
  await audit(page, 'media')

  // A shared media item opens the viewer panel for its own audit.
  await seedMessageAttachments(page, [
    {
      name: 'axe-photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64'
      )
    },
    { name: 'axe-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('axe document') }
  ])
  await page.locator('media-grid-view button.media-tile[data-kind="photo"]').click()
  await expect(page.locator('media-viewer-panel .media-viewer')).toBeVisible()
  await expect(page.locator('media-viewer-panel')).not.toContainText('{{')
  await audit(page, 'media viewer')
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(page.locator('media-viewer-panel .media-viewer')).toBeHidden()

  // A document opens the document detail inside the media surface.
  await page.locator('media-grid-view button.media-tile[data-kind="document"]').click()
  const documentDetail = page.locator('media-viewer-panel curation-document-detail')
  await expect(documentDetail).toBeVisible()
  await expect(documentDetail.locator('[data-doc-title="true"]')).toHaveText('axe-notes.txt')
  await expect(documentDetail).not.toContainText('{{')
  await audit(page, 'document detail')

  await openApp(page, '/app/?rail=core.links&list=links&detail=link')
  await expect(page.locator('links-list-view')).toBeVisible()
  await expect(page.locator('links-list-view')).not.toContainText('{{')
  await audit(page, 'links')

  await openApp(page, '/app/?rail=core.calls&list=calls&detail=call')
  await expect(page.locator('calls-history-view')).toBeVisible()
  await expect(page.locator('calls-history-view')).not.toContainText('{{')
  await audit(page, 'calls')
})

test('room overlay modals have no axe violations @a11y @responsive', async ({ page }) => {
  // The member request (and its spinner) only runs with a session token.
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await openApp(page, '/app/')
  await page.locator('rail-host .rail-host').waitFor()
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Axe Overlay Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0)

  await page.locator('[data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await audit(page, 'room settings')

  // Hold the member request so the loading spinner is on screen for its audit.
  let releaseMembers
  const membersGate = new Promise((resolve) => { releaseMembers = resolve })
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members(\?.*)?$/, async (route) => {
    await membersGate
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        members: [
          { type: 'user', user_id: 'u-a', role: 'owner' },
          { type: 'user', user_id: 'u-b', role: 'member' }
        ],
        next_cursor: null
      })
    })
  })
  await page.locator('[data-action="open-room-members"]').click()
  const membersSubpage = page.getByRole('region', { name: 'Room members' })
  await expect(membersSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Room members' })).toHaveCount(0)
  await expect(membersSubpage.locator('ui-spinner')).toBeVisible()
  await audit(page, 'room members loading')
  releaseMembers()
  await expect(membersSubpage.locator('ui-spinner')).toBeHidden()
  await audit(page, 'room members')

  // Escape pops the inline subpage back to Room settings, not out of the drawer.
  await page.keyboard.press('Escape')
  await expect(membersSubpage).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await page.locator('[data-action="open-room-invite"]').click()
  const inviteSubpage = page.getByRole('region', { name: 'Room invites' })
  await expect(inviteSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Room invites' })).toHaveCount(0)
  await audit(page, 'room invites')

  // Safety-number verification stacks as another inline subpage.
  await page.keyboard.press('Escape')
  await expect(inviteSubpage).toHaveCount(0)
  await page.locator('[data-action="open-room-members"]').click()
  await expect(membersSubpage.locator('[data-action="verify-member"]').first()).toBeVisible()
  await membersSubpage.locator('[data-action="verify-member"]').first().click()
  const safetySubpage = page.getByRole('region', { name: 'Safety number' })
  await expect(safetySubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Safety number' })).toHaveCount(0)
  await audit(page, 'safety number')
})

test('settings overlay modals have no axe violations @a11y @responsive', async ({ page }) => {
  // A session token makes the devices modal hit its (gated) endpoint.
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await openApp(page, '/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
  await expect(page.locator('settings-detail-view')).toBeVisible()

  await page.locator('[data-action="edit-display-name"]').click()
  const profileSubpage = page.getByRole('region', { name: 'Profile' })
  await expect(profileSubpage).toBeVisible()
  await expect(page.locator('profile-edit-view ui-modal[role="dialog"]')).toHaveCount(0)
  await audit(page, 'profile edit')
  await page.keyboard.press('Escape')
  await expect(profileSubpage).toHaveCount(0)

  await page.locator('[data-action="open-devices"]').click()
  const devicesSubpage = page.getByRole('region', { name: 'Linked devices' })
  await expect(devicesSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Linked devices' })).toHaveCount(0)
  await audit(page, 'linked devices')
  await page.keyboard.press('Escape')
  await expect(devicesSubpage).toHaveCount(0)

  await page.locator('[data-action="open-password"]').click()
  const passwordSubpage = page.getByRole('region', { name: 'Change password' })
  await expect(passwordSubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Change password' })).toHaveCount(0)
  await audit(page, 'change password')
  await page.keyboard.press('Escape')
  await expect(passwordSubpage).toHaveCount(0)

  await page.locator('[data-action="open-recovery"]').click()
  const recoverySubpage = page.getByRole('region', { name: 'Regenerate recovery codes' })
  await expect(recoverySubpage).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Regenerate recovery codes' })).toHaveCount(0)
  await audit(page, 'recovery codes')
  await page.keyboard.press('Escape')
  await expect(recoverySubpage).toHaveCount(0)

  // Delete account is a typed destructive confirmation and remains a dialog.
  await page.locator('[data-action="open-delete-account"]').click()
  await expect(page.getByRole('dialog', { name: 'Delete account' })).toBeVisible()
  await audit(page, 'delete account')
  await page.keyboard.press('Escape')
})

test('session surfaces have no axe violations @a11y @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.locator('[data-action="create-room"]').click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Session Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-thread-view')).toBeVisible()

  await page.locator('[data-action="open-sessions"]').click()
  await expect(page.locator('hangouts-list-view')).toBeVisible()
  await page.locator('hangouts-list-view [data-action="create-hangout"]').click()
  await expect(page.locator('hangouts-create-modal ui-modal [role="dialog"]')).toBeVisible()
  await audit(page, 'create session')

  await page.locator('hangouts-create-modal input[name="name"]').fill('Axe Session')
  await page.locator('hangouts-create-modal [data-modal-confirm]').click()
  await expect(page.locator('hangouts-strip-banner .c-session-bar--active')).toBeVisible()
  await audit(page, 'session bar')

  await page.locator('hangouts-strip-banner [data-action="expand-session"]').click()
  await expect(page.locator('hangouts-full-view')).toBeVisible()
  await expect.poll(() => page.locator('hangouts-full-view .session-full').evaluate((el) => getComputedStyle(el).colorScheme)).toBe('dark')
  await audit(page, 'session full view')

  await page.locator('hangouts-full-view [data-action="delete-session"]').click()
  await expect(page.locator('hangouts-close-modal ui-modal [role="dialog"]')).toBeVisible()
  await audit(page, 'close session')
})

test('join overlay has no axe violations @a11y @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.join&detail=join&id=ATOLL-42')
  await expect(page.locator('join-room-view')).toBeVisible()
  await expect(page.locator('join-room-view')).not.toContainText('{{')
  await audit(page, 'join')
})
