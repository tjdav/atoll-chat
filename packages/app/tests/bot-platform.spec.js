import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'
import { generateUserKeyPair } from '../src/lib/bot/crypto.js'

const audit = async (page, name) => {
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, `${name}:\n${violations.join('\n')}`).toEqual([])
}

const CAPABILITIES = {
  version: '3.0.6',
  bots_enabled: true,
  capsules_enabled: true
}

const BOT_META = {
  botId: 'bot-1',
  capsuleId: 'cap-1',
  displayName: 'Magic Bot',
  handle: 'magic',
  status: 'active',
  activeVersion: '1.0.0',
  activeVersionId: 'ver-1',
  capabilities: ['read_commands', 'post_message', 'manage_surfaces'],
  commands: [{ name: 'shake', description: 'Shake the ball' }],
  settings: [],
  actions: [{ name: 'shake', description: 'Shake', argsSchema: { type: 'object', properties: {} } }],
  assetSlots: [],
  surfaces: [
    { id: 'main', kind: 'modal', scope: 'room', label: 'Magic' },
    { id: 'side', kind: 'detail', scope: 'room', label: 'Side panel' }
  ],
  keyBundle: { version: 1, botCommandPubkey: 'pub' }
}

const GRANT = {
  id: 'grant-1',
  room_id: 'room',
  bot_id: 'bot-1',
  capsule_id: 'cap-1',
  capsule_name: 'Magic Bot',
  capsule_handle: 'magic',
  version: '1.0.0',
  status: 'active',
  scopes: ['read_commands']
}

async function seedSession (page) {
  await page.addInitScript(() => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:derived:identity_private_key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  })
}

async function createEmptyRoom (page, name) {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  return page.evaluate(() => new URLSearchParams(location.search).get('id'))
}

test('room bot grants edit capabilities and persist surface visibility @chat @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ capsules: [] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(BOT_META)
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ grants: [GRANT] })
  }))
  let patchedScopes = null
  await page.route(/\/api\/v1\/rooms\/[^/]+\/bots\/bot-1$/, (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    patchedScopes = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...GRANT, scopes: patchedScopes.scopes })
    })
  })
  let patchedMetadata = null
  await page.route(/\/api\/v1\/rooms\/[^/]+$/, (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    patchedMetadata = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ metadata_version: 2 })
    })
  })

  await openApp(page, '/app/')
  const roomId = await createEmptyRoom(page, 'Bot Grants Room')
  await openApp(page, `/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=bots-room-grants`)

  const modal = page.locator('bots-room-grants-modal')
  await expect(modal).toBeVisible()
  await expect(modal.locator('.bots-grants__title')).toContainText('Magic Bot')
  await expect(modal.locator('.bots-grants__title')).toContainText('@magic')
  await audit(page, 'room bot grants')

  // Grant capability save sends the selected capability set.
  const postMessage = modal.locator('input[data-capability="post_message"]')
  await expect(postMessage).not.toBeChecked()
  await postMessage.check()
  await modal.locator('[data-action="save-room-grant"]').click()
  await expect(modal.locator('[role="status"]')).toContainText('App permissions saved.')
  expect(patchedScopes?.scopes).toEqual(['read_commands', 'post_message'])

  // Surface visibility save persists disabled keys into encrypted room metadata.
  const mainSurface = modal.locator('input[data-surface-id="main"]')
  await expect(mainSurface).toBeChecked()
  await mainSurface.uncheck()
  await modal.locator('[data-action="save-room-surfaces"]').click()
  await expect(modal.locator('[role="status"]')).toContainText('Panel visibility saved.')
  await expect(mainSurface).not.toBeChecked()
  expect(typeof patchedMetadata?.metadata).toBe('string')
  expect(patchedMetadata.metadata.length).toBeGreaterThan(0)
})

test('bot detail add-to-chat preselects bot and capabilities in room manager @chat @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  const capsule = {
    id: 'cap-1',
    bot_id: 'bot-1',
    name: 'Helpy',
    handle: 'helpy',
    status: 'active',
    active_version: '1.0.0',
    active_version_id: 'ver-1',
    owner_user_id: 'user-test'
  }
  const meta = {
    ...BOT_META,
    displayName: 'Helpy',
    handle: 'helpy',
    capabilities: ['read_commands', 'use_operator_queue'],
    commands: [{ name: 'ask', description: 'Ask a helper' }],
    surfaces: [],
    actions: []
  }
  let grantPayload = null
  let granted = false
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      rooms: [
        { id: 'room-manageable', name: 'Team chat', current_user_role: 'owner', metadata_version: 1 },
        { id: 'room-admin', name: 'Ops chat', current_user_role: 'admin', metadata_version: 1 },
        { id: 'room-member', name: 'Members chat', current_user_role: 'member', metadata_version: 1 }
      ]
    })
  }))
  await page.route(/\/api\/v1\/rooms\/room-manageable$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'room-manageable', name: 'Team chat', current_user_role: 'owner', metadata_version: 1 })
  }))
  await page.route(/\/api\/v1\/rooms\/room-manageable\/bots$/, (route) => {
    if (route.request().method() === 'POST') {
      grantPayload = route.request().postDataJSON()
      granted = true
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'grant-1',
          room_id: 'room-manageable',
          bot_id: 'bot-1',
          capsule_id: 'cap-1',
          capsule_name: 'Helpy',
          capsule_handle: 'helpy',
          version: '1.0.0',
          status: 'active',
          scopes: grantPayload.scopes
        })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        grants: granted
          ? [{
              id: 'grant-1',
              room_id: 'room-manageable',
              bot_id: 'bot-1',
              capsule_id: 'cap-1',
              capsule_name: 'Helpy',
              capsule_handle: 'helpy',
              version: '1.0.0',
              status: 'active',
              scopes: grantPayload?.scopes ?? []
            }]
          : []
      })
    })
  })
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([capsule])
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(capsule)
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{ id: 'ver-1', version: '1.0.0', status: 'active' }])
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/assets$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ bindings: [] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meta)
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/(health|activity|tokens|operators)$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(route.request().url().endsWith('/tokens') || route.request().url().endsWith('/operators') ? [] : {})
  }))
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))

  await openApp(page, '/app/?rail=core.bots&list=bots&detail=bot-detail&id=cap-1')
  const detail = page.locator('bots-detail-view')
  await expect(detail).toBeVisible()

  // Existing apps keep the simpler update form with App terminology.
  await detail.locator('[data-action="upgrade-capsule"]').click()
  const upgrade = page.locator('bots-builder-modal')
  await expect(upgrade).toBeVisible()
  await expect(upgrade).toContainText('App builder')
  await expect(upgrade.getByLabel('App name')).toHaveValue('Helpy')
  await expect(upgrade.getByRole('button', { name: 'Find a template' })).toBeVisible()
  await upgrade.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(upgrade).toHaveCount(0)

  await detail.locator('[data-action="add-to-chat"]').click()

  const picker = page.locator('ui-modal', { hasText: 'Add Helpy to a chat' })
  await expect(picker).toBeVisible()
  const roomSelect = picker.locator('select')
  const roomNames = await roomSelect.locator('option').allTextContents()
  expect(roomNames.sort()).toEqual(['Ops chat', 'Team chat'])
  await roomSelect.selectOption('room-manageable')
  await picker.locator('[data-modal-confirm]').click()
  await expect(picker).toHaveCount(0)

  const grants = page.locator('bots-room-grants-modal')
  await expect(grants).toBeVisible()
  await expect(grants.locator('select').first()).toHaveValue('cap-1')
  await expect(grants.locator('input[data-capability="read_commands"]')).toBeChecked()
  await expect(grants.locator('input[data-capability="use_operator_queue"]')).toBeChecked()
  expect(grantPayload).toBeNull()
  await audit(page, 'add to chat preselect')

  await grants.locator('[data-action="grant-room-bot"]').click()
  await expect(grants.locator('[role="status"]')).toContainText('App permissions saved.')
  expect(grantPayload).toEqual({
    capsule_id: 'cap-1',
    scopes: ['read_commands', 'use_operator_queue']
  })
})

test('capsule surface modal mounts generated UI and renders runtime state shell @chat @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(BOT_META)
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ grants: [GRANT] })
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/surfaces$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{
      surface_id: 'main',
      bot_id: 'bot-1',
      capsule_id: 'cap-1',
      scope_kind: 'room',
      sequence: 1
    }])
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/sessions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sessions: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/manifest$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      capsuleId: 'cap-1',
      version: '1.0.0',
      handle: 'magic',
      actions: [{ name: 'shake', description: 'Shake', argsSchema: { type: 'object', properties: {} } }],
      ui: {
        componentTag: 'x-magic-8-ball',
        source: '<template><div class="magic-8-ball"><ui-text token="result"></ui-text><ui-button action="shake">Ask</ui-button></div></template><script type="module">export const getters = { result: ({ state }) => state.result ?? "Ask the Magic 8-Ball" }</script><style>.magic-8-ball { display: flex; flex-direction: column; gap: 8px; }</style>'
      }
    })
  }))
  await page.route(/\/api\/v1\/surfaces\/main\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))

  await openApp(page, '/app/')
  const roomId = await createEmptyRoom(page, 'Capsule Surface Room')
  await openApp(page, `/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=capsule-surfaces`)

  const modal = page.locator('bots-capsule-surfaces-modal')
  await expect(modal).toBeVisible()
  const surfaceButton = modal.locator('button[data-surface-id="main"]')
  await expect(surfaceButton).toContainText('Magic')
  await expect(surfaceButton).toContainText('modal · room')
  await expect(modal.locator('button[data-surface-id="side"]')).toContainText('Side panel')

  await surfaceButton.click()
  const surfaceHost = modal.locator('capsule-surface-host')
  await expect(surfaceHost).toBeVisible()
  await expect(surfaceHost.locator('.magic-8-ball')).toBeVisible()
  await expect(surfaceHost.locator('.magic-8-ball')).toContainText('Ask the Magic 8-Ball')
  await expect(surfaceHost.locator('ui-button')).toHaveText('Ask')
  await audit(page, 'capsule surface modal')

  await surfaceHost.locator('.capsule-surface__close').click()
  await expect(modal.locator('button[data-surface-id="main"]')).toBeVisible()
})

test('bot inbox preferences enforce opt-in block behavior @settings @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ capsules: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      id: 'cap-1',
      bot_id: 'bot-1',
      name: 'Magic Bot',
      handle: 'magic',
      status: 'active',
      active_version: '1.0.0',
      owner_user_id: 'user-test'
    })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{ version: '1.0.0', status: 'active', id: 'ver-1' }])
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(BOT_META)
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/(health|activity|tokens|operators)$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({})
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/assets$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ bindings: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [{ botId: 'bot-1', displayName: 'Magic Bot', handle: 'magic', unreadCount: 1 }] })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  let savedPrefs = null
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-1\/preferences$/, (route) => {
    if (route.request().method() === 'PUT') {
      savedPrefs = route.request().postDataJSON()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ botId: 'bot-1', ...savedPrefs })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ botId: 'bot-1', allowDirectMessages: true, blocked: false, muted: false })
    })
  })
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/encryption-key$/, (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ encryption_pubkey: 'server-key' })
    })
  })

  await openApp(page, '/app/?rail=core.bots&list=bots&detail=bot-detail&id=inbox:bot-1')
  const detail = page.locator('bots-detail-view')
  await expect(detail).toBeVisible()
  await expect(detail.locator('.bots-detail__section-title', { hasText: 'Preferences' })).toBeVisible()
  await audit(page, 'bot inbox preferences')
  const allow = detail.getByLabel('Let this app message me privately')
  const block = detail.getByLabel('Ignore this app')
  const mute = detail.getByLabel('Silence notifications')
  await expect(allow).toBeChecked()
  await block.check()
  await expect(allow).not.toBeChecked()
  await expect(allow).toBeDisabled()
  await mute.check()
  await detail.locator('[data-action="save-bot-preferences"]').click()
  await expect(detail.locator('[role="status"]')).toContainText('Preferences saved.')
  expect(savedPrefs).toEqual({
    allow_direct_messages: false,
    blocked: true,
    muted: true
  })
})

test('app builder chats through preview, permissions and add-to-chat @chat @a11y @responsive', async ({ page }, testInfo) => {
  const compact = testInfo.project.name === 'mobile'
  await seedSession(page)
  const matchBodies = []
  const composeBodies = []
  const compileBodies = []
  let deployBody = null
  let createdVersion = null
  let activatedVersion = null
  let capsuleCreated = false
  let grantPayload = null
  let grantCreated = false
  const previewSource = '<template><div class="magic-8-ball"><ui-text token="result"></ui-text><ui-button action="shake">Ask</ui-button></div></template><script type="module">export const getters = { result: ({ state }) => state.result ?? "Ask the Magic 8-Ball" }</script>'
  const capsuleView = () => ({
    id: 'cap-new',
    bot_id: 'bot-new',
    name: deployBody?.name ?? 'My 8-Ball',
    handle: deployBody?.handle ?? 'magic-8-ball',
    status: 'active',
    bot_status: 'active',
    active_version: '1.0.0',
    active_version_id: 'ver-1',
    owner_user_id: 'user-test'
  })
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/encryption-key$/, (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'encryption_key_not_registered' }) })
  })
  await page.route(/\/api\/v1\/rooms$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      rooms: [
        { id: 'room-manageable', name: 'Team chat', current_user_role: 'owner', metadata_version: 1 }
      ]
    })
  }))
  await page.route(/\/api\/v1\/rooms\/room-manageable$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'room-manageable', name: 'Team chat', current_user_role: 'owner', metadata_version: 1 })
  }))
  await page.route(/\/api\/v1\/rooms\/room-manageable\/bots$/, (route) => {
    if (route.request().method() === 'POST') {
      grantPayload = route.request().postDataJSON()
      grantCreated = true
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'grant-1',
          room_id: 'room-manageable',
          bot_id: 'bot-new',
          capsule_id: 'cap-new',
          capsule_name: 'Better 8-Ball',
          capsule_handle: 'magic-8-ball',
          version: '1.0.0',
          status: 'active',
          scopes: grantPayload.scopes
        })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        grants: grantCreated
          ? [{
              id: 'grant-1',
              room_id: 'room-manageable',
              bot_id: 'bot-new',
              capsule_id: 'cap-new',
              capsule_name: 'Better 8-Ball',
              capsule_handle: 'magic-8-ball',
              version: '1.0.0',
              status: 'active',
              scopes: grantPayload?.scopes ?? []
            }]
          : []
      })
    })
  })
  await page.route(/\/api\/v1\/capsules$/, (route) => {
    if (route.request().method() === 'POST') {
      deployBody = route.request().postDataJSON()
      capsuleCreated = true
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'cap-new',
          bot_id: 'bot-new',
          name: deployBody.name,
          handle: deployBody.handle ?? 'magic-8-ball',
          status: 'provisioning'
        })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(capsuleCreated ? [capsuleView()] : [])
    })
  })
  await page.route(/\/api\/v1\/capsules\/cap-new$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(capsuleView())
  }))
  await page.route(/\/api\/v1\/capsules\/cap-new\/versions$/, (route) => {
    if (route.request().method() === 'POST') {
      createdVersion = route.request().postDataJSON()
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ version: '1.0.0', status: 'draft' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(createdVersion ? [{ id: 'ver-1', version: '1.0.0', status: 'active' }] : [])
    })
  })
  await page.route(/\/api\/v1\/capsules\/cap-new\/versions\/1\.0\.0\/activate$/, (route) => {
    activatedVersion = '1.0.0'
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: '1.0.0', status: 'active' })
    })
  })
  await page.route(/\/api\/v1\/bots\/bot-new$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ...BOT_META,
      botId: 'bot-new',
      capsuleId: 'cap-new',
      displayName: 'Better 8-Ball',
      handle: 'magic-8-ball',
      capabilities: ['read_commands', 'post_message'],
      surfaces: [],
      actions: []
    })
  }))
  await page.route(/\/api\/v1\/capsules\/build\/match$/, (route) => {
    matchBodies.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'match',
        recipeId: 'magic-8-ball',
        confidence: 0.92,
        recipe: {
          id: 'magic-8-ball',
          label: 'Magic 8-Ball',
          description: 'Answers yes/no questions with a fortune.',
          capabilities: ['read_commands', 'post_message']
        }
      })
    })
  })
  await page.route(/\/api\/v1\/capsules\/build\/compose$/, (route) => {
    composeBodies.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'composition',
        draftId: 'draft-1',
        recipeId: 'magic-8-ball',
        recipeVersion: '1.0.0',
        recipe: {
          label: 'Magic 8-Ball',
          description: 'Answers yes/no questions with a fortune.',
          capabilities: ['read_commands', 'post_message']
        },
        capabilities: ['read_commands', 'post_message'],
        slots: {},
        provenance: { mode: 'recipe', engineVersion: '0.1.0' }
      })
    })
  })
  await page.route(/\/api\/v1\/capsules\/build\/preview$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      kind: 'preview',
      synthetic: true,
      sideEffects: false,
      trigger: 'shake',
      result: { type: 'text' },
      effects: [{ type: 'reply-local' }],
      stateDiffs: []
    })
  }))
  await page.route(/\/api\/v1\/capsules\/build\/compile$/, (route) => {
    const body = route.request().postDataJSON()
    compileBodies.push(body)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body.preview
        ? {
            kind: 'preview',
            ui: { componentTag: 'x-magic-8-ball', source: previewSource },
            manifest: {
              capsuleId: 'cap-new',
              version: '0.1.0',
              name: body.name ?? 'My 8-Ball',
              handle: body.handle || 'magic-8-ball',
              actions: [{ name: 'shake', argsSchema: { type: 'object', properties: {} } }]
            }
          }
        : {
            kind: 'compiled',
            ui: { componentTag: 'x-magic-8-ball', source: previewSource },
            manifest: {
              schemaVersion: '1.0',
              capsuleId: 'cap-new',
              version: '1.0.0',
              name: body.name ?? 'Better 8-Ball',
              handle: body.handle || 'magic-8-ball',
              actions: [{ name: 'shake', argsSchema: { type: 'object', properties: {} } }]
            }
          })
    })
  })

  await openApp(page, '/app/?rail=core.bots&list=bots')
  await expect(page.locator('bots-list-view')).toBeVisible()
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()
  await expect(builder.locator('.app-builder__title')).toHaveText('New app')
  const shellBox = await builder.locator('.app-builder__shell').boundingBox()
  expect(shellBox).toBeTruthy()
  if (compact) {
    expect(Math.abs(shellBox.width - page.viewportSize().width)).toBeLessThanOrEqual(1)
    expect(Math.abs(shellBox.height - page.viewportSize().height)).toBeLessThanOrEqual(1)
  } else {
    expect(shellBox.width).toBeGreaterThanOrEqual(640)
    expect(shellBox.width).toBeLessThanOrEqual(720)
  }
  await expect(builder.locator('.app-builder__row--assistant .app-builder__message').first()).toContainText('What should your app do?')
  await expect(builder.locator('.app-builder__starter')).toHaveCount(3)
  const composer = builder.locator('chat-composer')
  const sendButton = composer.locator('[data-testid="send"]')
  const sendIcon = composer.locator('.composer-bar__send ui-icon')
  await expect(composer).toBeVisible()
  await expect(builder.locator('.app-builder__field')).toHaveCount(0)
  await expect(builder.locator('.app-builder__mic')).toHaveCount(0)
  await expect(composer.locator('.composer-bar__attach')).toBeHidden()
  await expect(composer.locator('.composer-bar__emoji')).toBeHidden()
  await expect(sendButton).toHaveAttribute('aria-label', 'Record your answer')
  await expect(sendIcon).toHaveAttribute('name', 'microphone')

  await builder.locator('[data-starter="magic 8 ball"]').click()
  await expect(builder.locator('.app-builder__row--user .app-builder__message').first()).toHaveText('Magic 8-Ball')
  await expect(builder.locator('.app-builder__draft-title')).toHaveText('Magic 8-Ball')
  await expect(builder.locator('.app-builder__input')).toHaveValue('Magic 8-Ball')
  await expect(sendButton).toHaveAttribute('aria-label', 'Send')
  await expect(sendIcon).toHaveAttribute('name', 'plane-2')
  await expect(sendButton).toBeEnabled()
  await expect(builder.locator('.app-builder__edit-btn')).toHaveCount(1)
  expect(matchBodies[0]).toMatchObject({ intent: 'magic 8 ball' })
  expect(composeBodies[0]).toMatchObject({ intent: 'magic 8 ball', recipeId: 'magic-8-ball' })

  // The name step never exposes voice input, even when the field is empty.
  await builder.locator('.app-builder__input').fill('')
  await expect(sendButton).toBeDisabled()
  await expect(sendButton).toHaveAttribute('aria-label', 'Send')
  await expect(sendIcon).toHaveAttribute('name', 'plane-2')
  await builder.locator('.app-builder__input').fill('My 8-Ball')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__review')).toBeVisible()
  await expect(builder.locator('.app-builder__review')).toContainText('Ready to create My 8-Ball?')
  await expect(builder.locator('.app-builder__preview-card .magic-8-ball')).toBeVisible()
  await expect(builder.locator('.app-builder__review')).toContainText('Respond when someone uses its commands')
  await expect(builder.locator('.app-builder__review')).toContainText('Send messages in the chat')
  await expect(builder.locator('.app-builder__review')).toContainText('Trigger: shake')
  await expect(builder.locator('.app-builder__review')).toContainText('No real side effects')
  await builder.locator('.app-builder__preview-card .magic-8-ball ui-button button').click()
  await expect(builder.locator('.app-builder__preview-card')).toContainText('Preview action: shake')
  await audit(page, 'app builder review')

  await builder.getByRole('button', { name: 'Open full preview' }).click()
  const sheet = builder.locator('.app-builder__sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('.magic-8-ball')).toBeVisible()
  await expect(sheet.locator('.magic-8-ball')).toContainText('Ask the Magic 8-Ball')
  await sheet.locator('[aria-label="Back"]').click()
  await expect(sheet).toBeHidden()

  // Editing a completed answer refreshes only the affected downstream steps.
  await builder.locator('.app-builder__row--user').filter({ hasText: 'My 8-Ball' }).locator('.app-builder__edit-btn').click()
  await expect(builder.locator('.app-builder__input')).toHaveValue('My 8-Ball')
  await builder.locator('.app-builder__input').fill('Better 8-Ball')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__review')).toContainText('Ready to create Better 8-Ball?')
  await expect(builder.locator('.app-builder__row--assistant').filter({ hasText: 'Updated — the preview and next steps were refreshed.' })).toBeVisible()
  expect(matchBodies).toHaveLength(1)
  expect(composeBodies).toHaveLength(1)
  expect(compileBodies.filter((entry) => entry.preview)).toHaveLength(2)

  await builder.getByRole('button', { name: 'Approve and create app' }).click()
  const doneCard = builder.locator('.app-builder__row--assistant').filter({ hasText: 'Better 8-Ball is ready.' })
  await expect(doneCard).toBeVisible()
  await expect(doneCard.getByRole('button', { name: 'Add to a chat' })).toBeVisible()
  await expect(doneCard.getByRole('button', { name: 'View app' })).toBeVisible()
  await expect(doneCard.getByRole('button', { name: 'Close', exact: true })).toBeVisible()
  await audit(page, 'app builder done')
  expect(deployBody?.name).toBe('Better 8-Ball')
  expect(deployBody?.draft_id).toBe('draft-1')
  expect(deployBody?.approved_composition?.kind).toBe('composition')
  expect(deployBody).not.toHaveProperty('handle')
  expect(createdVersion?.capsuleId).toBe('cap-new')
  expect(createdVersion?.version).toBe('1.0.0')
  expect(activatedVersion).toBe('1.0.0')

  await doneCard.getByRole('button', { name: 'Add to a chat' }).click()
  const picker = page.locator('ui-modal', { hasText: 'Add Better 8-Ball to a chat' })
  await expect(picker).toBeVisible()
  await picker.locator('select').selectOption('room-manageable')
  await picker.locator('[data-modal-confirm]').click()
  await expect(picker).toHaveCount(0)
  await expect(builder).toHaveCount(0)
  const grants = page.locator('bots-room-grants-modal')
  await expect(grants).toBeVisible()
  await expect(grants.locator('select').first()).toHaveValue('cap-new')
  await expect(grants.locator('input[data-capability="read_commands"]')).toBeChecked()
  await expect(grants.locator('input[data-capability="post_message"]')).toBeChecked()
  await audit(page, 'app builder add to chat')
})

test('app builder loads starter cards from the engine catalog @chat', async ({ page }) => {
  await seedSession(page)
  const matchBodies = []
  let catalogQuery = null
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  await page.route(/\/api\/v1\/capsules\/build\/catalog/, (route) => {
    catalogQuery = new URL(route.request().url()).searchParams.get('locale')
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        catalogVersion: '1.0',
        recipes: [
          {
            id: 'magic-8-ball',
            label: 'Boule magique',
            description: 'Répond aux questions par oui ou non.',
            intents: ['boule magique', 'boule magique 8']
          },
          {
            id: 'echo-command',
            label: 'Echo catalog',
            description: 'Catalog echo copy.',
            intents: ['echo a message']
          }
        ]
      })
    })
  })
  await page.route(/\/api\/v1\/capsules\/build\/match$/, (route) => {
    matchBodies.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ kind: 'refusal', refusal: { code: 'no_match' }, candidates: [] })
    })
  })

  await openApp(page, '/app/?rail=core.bots&list=bots')
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()
  await expect(builder.locator('.app-builder__starter')).toHaveCount(2)
  await expect(builder.locator('.app-builder__starter-title').first()).toHaveText('Boule magique')
  await expect(builder.locator('.app-builder__starter-desc').first()).toHaveText('Répond aux questions par oui ou non.')
  expect(catalogQuery).toBe('en')
  await builder.locator('[data-starter="boule magique"]').click()
  await expect(builder.locator('.app-builder__row--user .app-builder__message').first()).toHaveText('Boule magique')
  expect(matchBodies[0]).toEqual({ intent: 'boule magique', locale: 'en' })
})

test('app builder browses and filters catalog recipes by category and tag @chat', async ({ page }) => {
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  await page.route(/\/api\/v1\/capsules\/build\/catalog/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      catalogVersion: '1.0',
      recipes: [
        {
          id: 'magic-8-ball',
          label: 'Magic 8-Ball',
          description: 'Answers yes/no questions.',
          category: 'fun',
          tags: ['fortune', 'decision'],
          intents: ['magic 8 ball']
        },
        {
          id: 'joke',
          label: 'Daily Joke',
          description: 'Tells a joke.',
          category: 'fun',
          tags: ['joke', 'humor'],
          intents: ['daily joke']
        },
        {
          id: 'notes',
          label: 'Notes',
          description: 'Saves room notes.',
          category: 'utility',
          tags: ['notes', 'memory'],
          intents: ['save a note']
        }
      ]
    })
  }))

  await openApp(page, '/app/?rail=core.bots&list=bots')
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()
  await expect(builder.locator('.app-builder__starter')).toHaveCount(3)
  await expect(builder.locator('.app-builder__filters')).toBeVisible()
  await expect(builder.locator('.app-builder__chip')).toHaveText(['All', 'Fun', 'Utility'])
  await builder.locator('[data-catalog-category="fun"]').click()
  await expect(builder.locator('.app-builder__starter')).toHaveCount(2)
  await expect(builder.locator('[data-catalog-category="fun"]')).toHaveAttribute('aria-pressed', 'true')
  await builder.locator('select[data-catalog-tag]').selectOption('joke')
  await expect(builder.locator('.app-builder__starter')).toHaveCount(1)
  await expect(builder.locator('.app-builder__starter-title')).toHaveText('Daily Joke')
  await builder.locator('select[data-catalog-tag]').selectOption('memory')
  await expect(builder.locator('.app-builder__starter')).toHaveCount(0)
  await expect(builder.locator('.app-builder__card-text')).toContainText('No templates match these filters.')
  await builder.locator('[data-action="clear-catalog-filters"]').click()
  await expect(builder.locator('.app-builder__starter')).toHaveCount(3)
  await expect(builder.locator('[data-catalog-category=""]')).toHaveAttribute('aria-pressed', 'true')
  await builder.locator('[data-catalog-category="utility"]').click()
  await expect(builder.locator('.app-builder__starter-title')).toHaveText('Notes')
})

test('app builder handles refusals, candidates, template options, advanced settings and partial setup @chat @a11y', async ({ page }) => {
  await seedSession(page)
  const matchBodies = []
  const composeBodies = []
  const compileBodies = []
  let deployBody = null
  let partialVersion = null
  let nonPreviewCompiles = 0
  const previewSource = '<template><div class="magic-8-ball"><ui-text token="result"></ui-text><ui-button action="shake">Ask</ui-button></div></template><script type="module">export const getters = { result: ({ state }) => state.result ?? "Ask the Magic 8-Ball" }</script>'
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/encryption-key$/, (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'encryption_key_not_registered' }) })
  })
  await page.route(/\/api\/v1\/capsules$/, (route) => {
    if (route.request().method() === 'POST') {
      deployBody = route.request().postDataJSON()
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'cap-partial',
          bot_id: 'bot-partial',
          name: deployBody.name,
          handle: deployBody.handle ?? 'snake-eyes',
          status: 'provisioning'
        })
      })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
  })
  const capsuleView = {
    id: 'cap-partial',
    bot_id: 'bot-partial',
    name: 'Snake Eyes',
    handle: 'snake-eyes',
    status: 'active',
    bot_status: 'active',
    active_version: '1.0.0',
    active_version_id: 'ver-1',
    owner_user_id: 'user-test'
  }
  await page.route(/\/api\/v1\/capsules\/cap-partial$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(capsuleView)
  }))
  await page.route(/\/api\/v1\/capsules\/cap-partial\/versions$/, (route) => {
    if (route.request().method() === 'POST') {
      partialVersion = route.request().postDataJSON()
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ version: '1.0.0', status: 'draft' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(partialVersion ? [{ id: 'ver-1', version: '1.0.0', status: 'active' }] : [])
    })
  })
  await page.route(/\/api\/v1\/capsules\/cap-partial\/versions\/1\.0\.0\/activate$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version: '1.0.0', status: 'active' })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-partial\/versions\/1\.0\.0\/assets$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ bindings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-partial\/versions\/1\.0\.0\/manifest$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      capsuleId: 'cap-partial',
      version: '1.0.0',
      handle: 'snake-eyes',
      actions: [{ name: 'shake', argsSchema: { type: 'object', properties: {} } }],
      ui: { componentTag: 'x-magic-8-ball', source: previewSource }
    })
  }))
  await page.route(/\/api\/v1\/bots\/bot-partial$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ...BOT_META,
      botId: 'bot-partial',
      capsuleId: 'cap-partial',
      displayName: 'Snake Eyes',
      handle: 'snake-eyes',
      capabilities: ['read_commands', 'post_message'],
      surfaces: [],
      actions: []
    })
  }))
  await page.route(/\/api\/v1\/bots\/bot-partial\/(health|activity|tokens|operators)$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(route.request().url().endsWith('/tokens') || route.request().url().endsWith('/operators') ? [] : {})
  }))
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-partial\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-partial\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-partial\/preferences$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ botId: 'bot-partial', allowDirectMessages: false, blocked: false, muted: false })
  }))
  await page.route(/\/api\/v1\/capsules\/build\/match$/, (route) => {
    const body = route.request().postDataJSON()
    matchBodies.push(body)
    if (body.intent.includes('coffee')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'refusal', candidates: [] })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'ambiguous',
        candidates: [
          { recipeId: 'magic-8-ball', label: 'Magic 8-Ball', description: 'Fortune teller' },
          { recipeId: 'helper', label: 'Ask a person', description: 'Human helper' }
        ]
      })
    })
  })
  await page.route(/\/api\/v1\/capsules\/build\/compose$/, (route) => {
    const body = route.request().postDataJSON()
    composeBodies.push(body)
    if (!body.slots?.opening) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'needs_slots',
          slots: [
            { name: 'opening', type: 'string', question: 'Opening line', required: true },
            { name: 'count', type: 'number', question: 'Count', required: false }
          ]
        })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'composition',
        draftId: 'draft-2',
        recipeId: 'magic-8-ball',
        recipeVersion: '1.0.0',
        recipe: {
          label: 'Magic 8-Ball',
          description: 'Fortune teller',
          capabilities: ['read_commands']
        },
        capabilities: ['read_commands'],
        slots: body.slots,
        provenance: { mode: 'recipe', engineVersion: '0.1.0' }
      })
    })
  })
  await page.route(/\/api\/v1\/capsules\/build\/preview$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      kind: 'preview',
      synthetic: true,
      sideEffects: false,
      trigger: 'shake',
      result: { type: 'text' },
      effects: [],
      stateDiffs: []
    })
  }))
  await page.route(/\/api\/v1\/capsules\/build\/compile$/, (route) => {
    const body = route.request().postDataJSON()
    compileBodies.push(body)
    if (body.preview) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'preview',
          ui: { componentTag: 'x-magic-8-ball', source: previewSource },
          manifest: {
            capsuleId: 'cap-partial',
            version: '0.1.0',
            name: body.name,
            handle: body.handle || 'magic-8-ball',
            actions: [{ name: 'shake', argsSchema: { type: 'object', properties: {} } }]
          }
        })
      })
    }
    nonPreviewCompiles += 1
    if (nonPreviewCompiles === 1) {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'engine_unavailable' } })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'compiled',
        ui: { componentTag: 'x-magic-8-ball', source: previewSource },
        manifest: {
          schemaVersion: '1.0',
          capsuleId: 'cap-partial',
          version: '1.0.0',
          name: body.name ?? 'Snake Eyes',
          handle: body.handle || 'snake-eyes',
          actions: [{ name: 'shake', argsSchema: { type: 'object', properties: {} } }]
        }
      })
    })
  })

  await openApp(page, '/app/?rail=core.bots&list=bots')
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()

  // Refusal keeps the purpose step open with starters.
  await builder.locator('.app-builder__input').fill('make coffee')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__row--assistant').filter({ hasText: "I can't build that yet." })).toBeVisible()
  await expect(builder.locator('.app-builder__starter')).toHaveCount(3)

  // Ambiguous match asks for a candidate.
  await builder.locator('.app-builder__input').fill('fortune app')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  const candidate = builder.locator('[data-candidate="magic-8-ball"]')
  await expect(candidate).toBeVisible()
  await expect(builder.locator('[data-candidate="helper"]')).toBeVisible()
  await candidate.click()
  await expect(builder.locator('.app-builder__option-field')).toHaveCount(2)

  // Required/number validation and slot summary bubble.
  await builder.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(builder.locator('.app-builder__field-error').first()).toHaveText('This field is required.')
  await builder.locator('[data-slot-field="opening"]').fill('Hi there')
  await builder.locator('[data-slot-field="count"]').evaluate((element) => {
    element.type = 'text'
    element.value = 'abc'
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await builder.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(builder.locator('.app-builder__field-error').filter({ hasText: 'Enter a number.' })).toBeVisible()
  await builder.locator('[data-slot-field="count"]').fill('3')
  await builder.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(builder.locator('.app-builder__draft-title')).toHaveText('Magic 8-Ball')
  await expect(builder.locator('.app-builder__row--user').filter({ hasText: 'Opening line: Hi there · Count: 3' })).toBeVisible()
  expect(composeBodies.at(-1)?.slots).toEqual({ opening: 'Hi there', count: 3 })

  // Editing options refreshes the draft with the new values.
  await builder.locator('.app-builder__row--user').filter({ hasText: 'Opening line: Hi there' }).locator('.app-builder__edit-btn').click()
  await expect(builder.locator('[data-slot-field="opening"]')).toHaveValue('Hi there')
  await builder.locator('[data-slot-field="opening"]').fill('Hello')
  await builder.locator('[data-slot-field="count"]').fill('4')
  await builder.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(builder.locator('.app-builder__draft-title')).toBeVisible()
  await expect(builder.locator('.app-builder__row--assistant').filter({ hasText: 'Updated — the preview and next steps were refreshed.' })).toBeVisible()
  expect(composeBodies.at(-1)?.slots).toEqual({ opening: 'Hello', count: 4 })

  // Advanced menu: privacy default ephemeral, technical details and handle override.
  await builder.getByRole('button', { name: 'Advanced', exact: true }).click()
  const advanced = page.locator('ui-modal', { hasText: 'Technical details' })
  await expect(advanced).toBeVisible()
  const tierSelect = advanced.locator('select.c-input')
  await expect(tierSelect).toHaveValue('ephemeral')
  await expect(advanced.getByText("It's okay to save this to improve suggestions.")).toBeHidden()
  await expect(advanced).toContainText('Draft ID')
  await expect(advanced).toContainText('draft-2')
  await advanced.locator('input[placeholder="my-app"]').fill('snake-eyes')
  await tierSelect.selectOption('match_only')
  await expect(advanced.getByText("It's okay to save this to improve suggestions.")).toBeVisible()
  await advanced.locator('label.app-builder__check').filter({ hasText: "It's okay to save this to improve suggestions." }).locator('input').check()
  await advanced.locator('[data-modal-confirm]').click()
  await expect(advanced).toHaveCount(0)

  await builder.locator('.app-builder__input').fill('Snake Eyes')
  await builder.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(builder.locator('.app-builder__review')).toContainText('Ready to create Snake Eyes?')
  const previewCompile = compileBodies.filter((entry) => entry.preview).at(-1)
  expect(previewCompile).toMatchObject({ name: 'Snake Eyes', handle: 'snake-eyes', telemetryTier: 'match_only', telemetryConsent: true })

  // Partial failure keeps the created app and retries setup idempotently.
  await builder.getByRole('button', { name: 'Approve and create app' }).click()
  const partialCard = builder.locator('.app-builder__row--assistant').filter({ hasText: "The app was created, but setup didn't finish." })
  await expect(partialCard).toBeVisible()
  await expect(partialCard.getByRole('button', { name: 'Retry setup' })).toBeVisible()
  await expect(partialCard.getByRole('button', { name: 'View app' })).toBeVisible()
  expect(deployBody?.name).toBe('Snake Eyes')
  expect(deployBody?.handle).toBe('snake-eyes')
  expect(partialVersion).toBeNull()
  await audit(page, 'app builder partial setup')
  await partialCard.getByRole('button', { name: 'Retry setup' }).click()
  const doneCard = builder.locator('.app-builder__row--assistant').filter({ hasText: 'Snake Eyes is ready.' })
  await expect(doneCard).toBeVisible()
  expect(nonPreviewCompiles).toBe(2)
  expect(partialVersion?.capsuleId).toBe('cap-partial')
  expect(partialVersion?.version).toBe('1.0.0')

  await doneCard.getByRole('button', { name: 'View app' }).click()
  await expect(builder).toHaveCount(0)
  await expect(page.locator('bots-detail-view')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('detail')).toBe('bot-detail')
  expect(new URL(page.url()).searchParams.get('id')).toBe('cap-partial')
})

test('app builder voice input supports press-hold, hands-free, cancel, local transcription and retries @chat @a11y', async ({ page }) => {
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))

  await openApp(page, '/app/?rail=core.bots&list=bots')
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()
  const composer = builder.locator('chat-composer')
  const sendButton = composer.locator('[data-testid="send"]')
  const sendIcon = composer.locator('.composer-bar__send ui-icon')
  await expect(sendButton).toBeVisible()
  await expect(sendButton).toHaveAttribute('aria-label', 'Record your answer')
  await expect(sendIcon).toHaveAttribute('name', 'microphone')
  const sendBox = await sendButton.boundingBox()
  expect(sendBox?.width).toBeGreaterThanOrEqual(44)
  expect(sendBox?.height).toBeGreaterThanOrEqual(44)

  await page.evaluate(() => {
    const builder = document.querySelector('bots-app-builder')
    const transcription = builder._resolvedClientContext.transcription
    window.__sttCalls = []
    window.__sttBlobs = []
    window.__sttAttempt = 0
    window.__sttMode = 'success'
    transcription.transcribe = async (blob, options) => {
      window.__sttCalls.push({ language: options.language, durationMs: options.durationMs, mode: options.mode })
      window.__sttBlobs.push(blob)
      window.__sttAttempt += 1
      options.onProgress?.({ stage: 'downloading', loadedBytes: 50, totalBytes: 100 })
      if (window.__sttMode === 'errorOnce' && window.__sttAttempt === 1) {
        throw new Error('transcription_manifest_unavailable:offline')
      }
      if (window.__sttMode === 'error') {
        throw new Error('transcription_model_unavailable:tinyasr')
      }
      if (window.__sttMode === 'errorOnce') {
        return { text: 'Recovered transcript', mode: 'fast' }
      }
      return await new Promise((resolve, reject) => {
        window.__sttResolve = resolve
        options.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('transcription_aborted'), { name: 'AbortError' }))
        }, { once: true })
      })
    }
  })

  // Slide-left cancel discards the recording without transcribing.
  const box = await sendButton.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2)
  await expect(builder.locator('.app-builder__voice-hint')).toHaveText('Release to cancel')
  await page.mouse.up()
  await expect(builder.locator('[data-action="stop-voice"]')).toHaveCount(0)
  await expect(builder.locator('.app-builder__voice-status')).toHaveCount(0)
  expect(await page.evaluate(() => window.__sttCalls.length)).toBe(0)

  // Quick tap is hands-free; explicit Stop transcribes while typing stays available.
  await sendButton.click()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await expect(builder.locator('.app-builder__voice-hint')).toHaveText('Tap to stop')
  await page.waitForTimeout(650)
  await builder.locator('[data-action="stop-voice"]').click()
  await expect(builder.locator('.app-builder__voice-status')).toContainText('Preparing speech model… 50%')
  const input = builder.locator('.app-builder__input')
  await expect(input).toBeEnabled()
  await input.fill('Hi brave world')
  await expect(sendButton).toHaveAttribute('aria-label', 'Send')
  await expect(sendIcon).toHaveAttribute('name', 'plane-2')
  await input.evaluate((element) => element.setSelectionRange(3, 8))
  await page.evaluate(() => { window.__sttResolve({ text: 'magic', mode: 'fast' }) })
  await expect(input).toHaveValue('Hi magic world')
  await expect(builder.locator('.app-builder__voice-status')).toHaveCount(0)
  await expect(builder.locator('.app-builder__hint')).toHaveText('Transcribed on this device — edit before sending.')
  expect(await page.evaluate(() => window.__sttCalls.length)).toBe(1)
  expect(await page.evaluate(() => window.__sttCalls[0].mode)).toBe('fast')

  // Transcription failure offers retry on the same recording and all recovery actions.
  await input.fill('')
  await expect(sendButton).toHaveAttribute('aria-label', 'Record your answer')
  await page.evaluate(() => { window.__sttMode = 'errorOnce'; window.__sttAttempt = 0 })
  await sendButton.click()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(650)
  await builder.locator('[data-action="stop-voice"]').click()
  await expect(builder.locator('.app-builder__voice-status')).toContainText("Couldn't load the transcription models.")
  for (const action of ['retry-transcription', 'record-again', 'discard-recording', 'open-transcription-settings']) {
    await expect(builder.locator(`[data-action="${action}"]`)).toBeVisible()
  }
  await builder.locator('[data-action="retry-transcription"]').click()
  await expect(builder.locator('.app-builder__voice-status')).toHaveCount(0)
  expect(await page.evaluate(() => window.__sttCalls.length)).toBe(3)
  expect(await page.evaluate(() => window.__sttBlobs.length === 3 && window.__sttBlobs[1] === window.__sttBlobs[2])).toBe(true)
  await expect(input).toHaveValue(/Recovered transcript/)

  // Discard drops the failed recording and restores the idle composer.
  await input.fill('')
  await expect(sendButton).toHaveAttribute('aria-label', 'Record your answer')
  await page.evaluate(() => { window.__sttMode = 'error'; window.__sttAttempt = 0 })
  await sendButton.click()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(650)
  await builder.locator('[data-action="stop-voice"]').click()
  await expect(builder.locator('[data-action="discard-recording"]')).toBeVisible()
  await builder.locator('[data-action="discard-recording"]').click()
  await expect(builder.locator('.app-builder__voice-status')).toHaveCount(0)
  await expect(builder.locator('.app-builder__voice')).toBeHidden()

  // Record again starts a fresh capture from the failure state.
  await input.fill('')
  await expect(sendButton).toHaveAttribute('aria-label', 'Record your answer')
  await page.evaluate(() => { window.__sttMode = 'error'; window.__sttAttempt = 0 })
  await sendButton.click()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(650)
  await builder.locator('[data-action="stop-voice"]').click()
  await expect(builder.locator('[data-action="record-again"]')).toBeVisible()
  await builder.locator('[data-action="record-again"]').click()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await expect(builder.locator('.app-builder__voice-hint')).toHaveText('Tap to stop')
  await builder.locator('[data-action="cancel-voice"]').click()
  await expect(builder.locator('.app-builder__voice')).toBeHidden()

  // Model errors link to Settings → Transcription.
  await input.fill('')
  await expect(sendButton).toHaveAttribute('aria-label', 'Record your answer')
  await page.evaluate(() => { window.__sttMode = 'error'; window.__sttAttempt = 0 })
  await sendButton.click()
  await expect(builder.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(650)
  await builder.locator('[data-action="stop-voice"]').click()
  await expect(builder.locator('[data-action="open-transcription-settings"]')).toBeVisible()
  await builder.locator('[data-action="open-transcription-settings"]').click()
  await expect(builder).toHaveCount(0)
  await expect(page).toHaveURL(/detail=settings-section/)
  await expect(page).toHaveURL(/id=transcription/)
})

test('app builder close and back discarding follows progress rules @chat', async ({ page }) => {
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await openApp(page, '/app/?rail=core.bots&list=bots')
  const builder = page.locator('bots-app-builder')
  const open = async () => {
    await page.locator('[data-action="new-capsule"]').click()
    await expect(builder).toBeVisible()
  }

  await open()
  await builder.locator('.app-builder__header [aria-label="Close"]').click()
  await expect(builder).toHaveCount(0)

  await open()
  await builder.locator('.app-builder__input').fill('hello')
  await builder.locator('.app-builder__header [aria-label="Close"]').click()
  const discard = page.locator('ui-modal', { hasText: 'Discard this app?' })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Keep editing' }).click()
  await expect(discard).toHaveCount(0)
  await expect(builder).toBeVisible()
  await expect(builder.locator('.app-builder__input')).toHaveValue('hello')

  await builder.locator('.app-builder__header [aria-label="Back"]').click()
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(builder).toHaveCount(0)

  await open()
  await builder.locator('.app-builder__header [aria-label="Back"]').click()
  await expect(builder).toHaveCount(0)
})

test('app builder hides the mic when recording is unsupported @chat', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: undefined })
  })
  await seedSession(page)
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))
  await openApp(page, '/app/?rail=core.bots&list=bots')
  await page.locator('[data-action="new-capsule"]').click()
  const builder = page.locator('bots-app-builder')
  await expect(builder).toBeVisible()
  const sendButton = builder.locator('chat-composer [data-testid="send"]')
  await expect(builder.locator('.app-builder__mic')).toHaveCount(0)
  await expect(sendButton).toHaveAttribute('aria-label', 'Send')
  await expect(builder.locator('chat-composer .composer-bar__send ui-icon')).toHaveAttribute('name', 'plane-2')
  await expect(sendButton).toBeDisabled()
})

test('bot detail uploads, binds and shows room/session asset slots @chat @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  const assetSlots = [
    { id: 'cover.image', type: 'image', scope: 'room', required: false, label: 'Cover', mimeTypes: ['image/png'], maxBytes: 100000 },
    { id: 'session.art', type: 'image', scope: 'session', required: false, label: 'Session art', mimeTypes: ['image/png'], maxBytes: 100000 }
  ]
  const capsule = {
    id: 'cap-1',
    bot_id: 'bot-1',
    name: 'Asset Bot',
    handle: 'asset-bot',
    status: 'active',
    active_version: '1.0.0',
    active_version_id: 'ver-1',
    owner_user_id: 'user-test'
  }
  const meta = {
    ...BOT_META,
    displayName: 'Asset Bot',
    handle: 'asset-bot',
    assetSlots
  }
  const uploadedBodies = []
  const boundBodies = []
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'room-asset-1', name: 'Asset Room' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rooms: [{ id: 'room-asset-1', name: 'Asset Room', current_user_role: 'owner', metadata_version: 1 }]
      })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-asset-1\/sessions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sessions: [{ id: 'sess-1', metadata: null }] })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([capsule])
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(capsule)
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{ id: 'ver-1', version: '1.0.0', status: 'active' }])
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/assets$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ bindings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/assets\/(cover\.image|session\.art)$/, (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    boundBodies.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
  })
  await page.route(/\/api\/v1\/capsules\/cap-1\/assets$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const uploadedBody = route.request().postDataJSON()
    uploadedBodies.push(uploadedBody)
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        id: `asset-${uploadedBodies.length}`,
        capsule_id: 'cap-1',
        scope_kind: uploadedBody.scope_kind,
        scope_key: uploadedBody.scope_key,
        mime_type: uploadedBody.mime_type,
        size_bytes: uploadedBody.size_bytes,
        key_wraps: uploadedBody.key_wraps
      })
    })
  })
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meta)
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/(health|activity|tokens|operators)$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(route.request().url().endsWith('/tokens') || route.request().url().endsWith('/operators') ? [] : {})
  }))
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/users\/me\/bot-inbox$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }))

  await openApp(page, '/app/')
  const roomId = await createEmptyRoom(page, 'Asset Room')
  expect(roomId).toBe('room-asset-1')
  await openApp(page, '/app/?rail=core.bots&list=bots&detail=bot-detail&id=cap-1')

  const detail = page.locator('bots-detail-view')
  await expect(detail).toBeVisible()
  const coverCard = detail.locator('.bots-detail__asset[data-slot-id="cover.image"]')
  const sessionCard = detail.locator('.bots-detail__asset[data-slot-id="session.art"]')
  await expect(coverCard).toContainText('No asset bound')
  await expect(sessionCard).toContainText('No asset bound')
  await expect(sessionCard).not.toHaveAttribute('data-unavailable', 'true')
  const roomSelect = coverCard.locator('select[aria-label="Room"]')
  await expect(roomSelect).toHaveValue('room-asset-1')
  const sessionSelect = sessionCard.locator('select[aria-label="Session"]')
  await expect(sessionSelect).toHaveValue('sess-1')
  await expect(sessionSelect.locator('option')).toHaveText(['Asset Room · Session'])
  await expect(sessionCard.locator('input[type="file"]')).toHaveCount(1)
  await audit(page, 'bot asset slots')

  await coverCard.locator('input[type="file"]').setInputFiles({
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  })
  await coverCard.locator('[data-action="upload-asset"]').click()
  await expect(detail.locator('.bots-detail__asset-status')).toContainText('Asset uploaded and bound.')
  await expect(coverCard).toContainText('Bound to asset-1 · image/png · 7 bytes')
  expect(uploadedBodies[0]?.scope_kind).toBe('room')
  expect(uploadedBodies[0]?.scope_key).toBe('room-asset-1')
  expect(uploadedBodies[0]?.mime_type).toBe('image/png')
  expect(typeof uploadedBodies[0]?.ciphertext).toBe('string')
  expect(uploadedBodies[0].key_wraps[0]).toMatchObject({
    recipient_kind: 'room-epoch',
    recipient_id: 'room-asset-1',
    epoch: 0
  })
  expect(typeof uploadedBodies[0].key_wraps[0].wrapped_key).toBe('string')
  expect(boundBodies[0]).toEqual({
    scope_kind: 'room',
    scope_key: 'room-asset-1',
    asset_id: 'asset-1'
  })

  await sessionCard.locator('input[type="file"]').setInputFiles({
    name: 'session.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6])
  })
  await sessionCard.locator('[data-action="upload-asset"]').click()
  await expect(sessionCard).toContainText('Bound to asset-2 · image/png · 7 bytes')
  expect(uploadedBodies[1]?.scope_kind).toBe('session')
  expect(uploadedBodies[1]?.scope_key).toBe('sess-1')
  expect(uploadedBodies[1]?.mime_type).toBe('image/png')
  expect(typeof uploadedBodies[1]?.ciphertext).toBe('string')
  expect(uploadedBodies[1].key_wraps[0]).toMatchObject({
    recipient_kind: 'room-epoch',
    recipient_id: 'room-asset-1',
    epoch: 0
  })
  expect(typeof uploadedBodies[1].key_wraps[0].wrapped_key).toBe('string')
  expect(boundBodies[1]).toEqual({
    scope_kind: 'session',
    scope_key: 'sess-1',
    asset_id: 'asset-2'
  })
})

test('bot detail version activation keeps asset reattach warning visible @chat @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  let activeVersion = '1.0.0'
  const capsule = () => ({
    id: 'cap-1',
    bot_id: 'bot-1',
    name: 'Asset Bot',
    handle: 'asset-bot',
    status: 'active',
    active_version: activeVersion,
    active_version_id: activeVersion === '1.0.0' ? 'ver-1' : 'ver-2',
    owner_user_id: 'user-test'
  })
  const meta = {
    ...BOT_META,
    displayName: 'Asset Bot',
    handle: 'asset-bot',
    assetSlots: [
      { id: 'cover.image', type: 'image', scope: 'room', required: false, label: 'Cover', mimeTypes: ['image/png'], maxBytes: 100000 }
    ]
  }
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ rooms: [] })
  }))
  await page.route(/\/api\/v1\/capsules$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([capsule()])
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(capsule())
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([
      { id: 'ver-1', version: '1.0.0', status: activeVersion === '1.0.0' ? 'active' : 'superseded' },
      { id: 'ver-2', version: '1.1.0', status: activeVersion === '1.1.0' ? 'active' : 'pending' }
    ])
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.1\.0\/activate$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    activeVersion = '1.1.0'
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: '1.1.0', status: 'active' })
    })
  })
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/assets$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      bindings: [{ slotId: 'cover.image', scopeKind: 'room', scopeKey: 'room-1', assetId: 'asset-1', mimeType: 'image/png', sizeBytes: 82 }]
    })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.1\.0\/assets$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ bindings: [] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meta)
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/(health|activity|tokens|operators)$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(route.request().url().endsWith('/tokens') || route.request().url().endsWith('/operators') ? [] : {})
  }))
  await page.route(/\/api\/v1\/users\/me\/bots\/bot-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/settings$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ settings: [] })
  }))

  await openApp(page, '/app/?rail=core.bots&list=bots&detail=bot-detail&id=cap-1')
  const detail = page.locator('bots-detail-view')
  const versionRow = detail.locator('.bots-detail__row', { hasText: '1.1.0' })
  await expect(versionRow).toContainText('pending')
  await versionRow.locator('[data-action="activate-version"]').click()
  await expect(versionRow).toContainText('active')
  const status = detail.locator('.bots-detail__summary[role="status"]', {
    hasText: 'from the previous version need to be attached again'
  })
  await expect(status).toBeVisible()
  await expect(status).toContainText('1 asset(s)')
  await audit(page, 'bot version activation')
})

test('capsule slot surfaces dock into shell slots and emit actions @chat @a11y @responsive', async ({ page }) => {
  await seedSession(page)
  const botKeys = generateUserKeyPair()
  let commandBody = null
  const source = '<template><div class="slot-widget"><ui-text token="label"></ui-text><ui-text token="label"></ui-text><ui-text token="label"></ui-text><ui-text token="label"></ui-text><ui-text token="label"></ui-text><ui-text token="label"></ui-text><ui-button action="ping">Ping</ui-button></div></template><script type="module">export const getters = { label: ({ state }) => state.label ?? "Docked Widget with a wide label" }</script>'
  const meta = {
    ...BOT_META,
    displayName: 'Slot Bot',
    handle: 'slot-bot',
    surfaces: [
      { id: 'header-widget', kind: 'slot', scope: 'room', slot: 'chat.headerActions', label: 'Header Widget' },
      { id: 'composer-widget', kind: 'slot', scope: 'room', slot: 'chat.composerToolbar', label: 'Composer Widget' },
      { id: 'main', kind: 'modal', scope: 'room', label: 'Main Modal' }
    ],
    actions: [{ name: 'ping', description: 'Ping', argsSchema: { type: 'object', properties: {} } }],
    keyBundle: { version: 1, botCommandPubkey: botKeys.publicKey }
  }
  const grant = {
    ...GRANT,
    room_id: 'room-slot-1',
    capsule_name: 'Slot Bot',
    capsule_handle: 'slot-bot'
  }
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/encryption-key$/, (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'encryption_key_not_registered' }) })
  })
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'room-slot-1', name: 'Slot Room' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rooms: [{ id: 'room-slot-1', name: 'Slot Room', current_user_role: 'owner', metadata_version: 1 }]
      })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-slot-1\/bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ grants: [grant] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meta)
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/manifest$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      capsuleId: 'cap-1',
      version: '1.0.0',
      handle: 'slot-bot',
      actions: meta.actions,
      ui: { componentTag: 'x-slot-widget', source }
    })
  }))
  await page.route(/\/api\/v1\/surfaces\/header-widget\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))
  await page.route(/\/api\/v1\/surfaces\/composer-widget\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))
  await page.route(/\/api\/v1\/surfaces\/main\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))
  await page.route(/\/api\/v1\/rooms\/room-slot-1\/bot-commands$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    commandBody = route.request().postDataJSON()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ command_id: 'cmd-1', state: 'queued' })
    })
  })
  await page.route(/\/api\/v1\/users\/me\/commands\/cmd-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'cmd-1', state: 'completed', result_ciphertext: null })
  }))

  await openApp(page, '/app/')
  const roomId = await createEmptyRoom(page, 'Slot Room')
  expect(roomId).toBe('room-slot-1')

  const slotWidget = page.locator('chat-room-header slot-host[name="chat.headerActions"] capsule-surface-host .capsule-surface[data-kind="slot"]')
  await expect(slotWidget).toBeVisible()
  await expect(slotWidget.locator('.slot-widget')).toContainText('Docked Widget')
  const composerSlot = page.locator('chat-composer-bar slot-host[name="chat.composerToolbar"] capsule-surface-host .capsule-surface[data-kind="slot"]')
  await expect(composerSlot).toBeVisible()
  const layout = await page.evaluate(() => {
    const caps = [...document.querySelectorAll('chat-room-header button')].find((btn) => btn.dataset.action === 'open-capsule-surfaces')
    const settings = document.querySelector('chat-room-header [aria-label="Room settings"]')
    const input = document.querySelector('.composer-bar__input')
    const viewport = window.innerWidth
    const rect = (el) => { const r = el?.getBoundingClientRect?.(); return r ? { x: r.x, right: r.right, width: r.width, height: r.height } : null }
    return { viewport, caps: rect(caps), settings: rect(settings), input: rect(input) }
  })
  expect(layout.caps).toBeTruthy()
  expect(layout.caps.x).toBeGreaterThanOrEqual(0)
  expect(layout.caps.right).toBeLessThanOrEqual(layout.viewport + 1)
  expect(layout.settings.x).toBeGreaterThanOrEqual(0)
  expect(layout.settings.right).toBeLessThanOrEqual(layout.viewport + 1)
  expect(layout.input.width).toBeGreaterThanOrEqual(60)
  await audit(page, 'docked capsule slot surface')

  await slotWidget.locator('ui-button').click()
  await expect.poll(() => commandBody).toBeTruthy()
  expect(commandBody.bot_id).toBe('bot-1')
  expect(commandBody.action).toBe('ping')
  expect(commandBody.origin.capsule_id).toBe('cap-1')

  await openApp(page, `/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=capsule-surfaces`)
  const modal = page.locator('bots-capsule-surfaces-modal')
  await expect(modal).toBeVisible()
  await expect(modal.locator('button[data-surface-id="main"]')).toBeVisible()
  await expect(modal.locator('button[data-surface-id="header-widget"]')).toHaveCount(0)
})

test('capsule rail, list and detail surfaces dock into native shell regions @chat @a11y @responsive', async ({ page }, testInfo) => {
  await seedSession(page)
  const botKeys = generateUserKeyPair()
  let commandBody = null
  const source = '<template><div class="dock-widget"><ui-text token="label"></ui-text><ui-button action="ping">Ping</ui-button></div></template><script type="module">export const getters = { label: ({ state }) => state.label ?? "Docked Widget" }</script>'
  const meta = {
    ...BOT_META,
    displayName: 'Dock Bot',
    handle: 'dock-bot',
    surfaces: [
      { id: 'main', kind: 'modal', scope: 'room', label: 'Main Modal' },
      { id: 'rail-board', kind: 'rail', scope: 'room', label: 'Rail Board' },
      { id: 'list-board', kind: 'list', scope: 'room', label: 'List Board' },
      { id: 'detail-board', kind: 'detail', scope: 'room', label: 'Detail Board' }
    ],
    actions: [{ name: 'ping', description: 'Ping', argsSchema: { type: 'object', properties: {} } }],
    keyBundle: { version: 1, botCommandPubkey: botKeys.publicKey }
  }
  const grant = {
    ...GRANT,
    room_id: 'room-dock-1',
    capsule_name: 'Dock Bot',
    capsule_handle: 'dock-bot'
  }
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/encryption-key$/, (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'encryption_key_not_registered' }) })
  })
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'room-dock-1', name: 'Dock Room' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rooms: [{ id: 'room-dock-1', name: 'Dock Room', current_user_role: 'owner', metadata_version: 1 }]
      })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-dock-1\/bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ grants: [grant] })
  }))
  await page.route(/\/api\/v1\/rooms\/room-dock-1\/surfaces$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  await page.route(/\/api\/v1\/rooms\/room-dock-1\/sessions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sessions: [] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meta)
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/manifest$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      capsuleId: 'cap-1',
      version: '1.0.0',
      handle: 'dock-bot',
      actions: meta.actions,
      ui: { componentTag: 'x-dock-widget', source }
    })
  }))
  await page.route(/\/api\/v1\/surfaces\/[^/]+\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))
  await page.route(/\/api\/v1\/rooms\/room-dock-1\/bot-commands$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    commandBody = route.request().postDataJSON()
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ command_id: 'cmd-1', state: 'queued' })
    })
  })
  await page.route(/\/api\/v1\/users\/me\/commands\/cmd-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'cmd-1', state: 'completed', result_ciphertext: null })
  }))

  await openApp(page, '/app/')
  const roomId = await createEmptyRoom(page, 'Dock Room')
  expect(roomId).toBe('room-dock-1')

  const viewport = page.viewportSize()
  const compact = testInfo.project.name === 'mobile'
  const openCatalog = async () => {
    await page.locator('chat-room-header [data-action="open-capsule-surfaces"]').click()
    const modal = page.locator('bots-capsule-surfaces-modal')
    await expect(modal).toBeVisible()
    return modal
  }

  let modal = await openCatalog()
  await expect(modal.locator('button[data-surface-id="main"]')).toBeVisible()
  await modal.locator('button[data-surface-id="list-board"]').click()
  await expect(modal).toHaveCount(0)
  const listDock = page.locator('.surface-host__dock--list capsule-surface-host[surface-id="list-board"]')
  await expect(listDock).toBeVisible()
  await expect(listDock.locator('.capsule-surface[data-kind="list"][data-docked="true"]')).toBeVisible()
  await expect(listDock.locator('.dock-widget')).toContainText('Docked Widget')
  const listPaneBox = await page.locator('.surface-host__list').boundingBox()
  const listDockBox = await listDock.boundingBox()
  expect(Math.abs(listDockBox.width - listPaneBox.width)).toBeLessThanOrEqual(2)
  expect(Math.abs(listDockBox.height - listPaneBox.height)).toBeLessThanOrEqual(2)
  if (compact) await expect(page.locator('.surface-host__detail')).toBeHidden()
  await audit(page, 'docked capsule list surface')
  await listDock.locator('.capsule-surface__close').click()
  await expect(listDock).toHaveCount(0)
  if (compact) await expect(page.locator('.surface-host__detail')).toBeVisible()

  modal = await openCatalog()
  await modal.locator('button[data-surface-id="detail-board"]').click()
  await expect(modal).toHaveCount(0)
  const detailDock = page.locator('.surface-host__dock--detail capsule-surface-host[surface-id="detail-board"]')
  await expect(detailDock).toBeVisible()
  await expect(detailDock.locator('.capsule-surface[data-kind="detail"][data-docked="true"]')).toBeVisible()
  await audit(page, 'docked capsule detail surface')
  await detailDock.locator('ui-button').click()
  await expect.poll(() => commandBody).toBeTruthy()
  expect(commandBody.bot_id).toBe('bot-1')
  expect(commandBody.action).toBe('ping')
  expect(commandBody.origin.capsule_id).toBe('cap-1')
  await detailDock.locator('.capsule-surface__close').click()
  await expect(detailDock).toHaveCount(0)

  modal = await openCatalog()
  await modal.locator('button[data-surface-id="rail-board"]').click()
  await expect(modal).toHaveCount(0)
  const railDock = page.locator('.surface-host__rail-dock capsule-surface-host[surface-id="rail-board"]')
  await expect(railDock).toBeVisible()
  await expect(railDock.locator('.capsule-surface[data-kind="rail"][data-docked="true"]')).toBeVisible()
  await expect(page.locator('[data-testid="surface-host"]')).toHaveAttribute('data-rail-dock', 'true')
  const railDockBox = await page.locator('.surface-host__rail-dock').boundingBox()
  if (compact) {
    expect(Math.abs(railDockBox.width - viewport.width)).toBeLessThanOrEqual(1)
    await expect(page.locator('.surface-host__list')).toBeHidden()
    await expect(page.locator('.surface-host__detail')).toBeHidden()
  } else {
    expect(railDockBox.width).toBeGreaterThanOrEqual(239)
  }
  await audit(page, 'docked capsule rail surface')
  await page.keyboard.press('Escape')
  await expect(railDock).toHaveCount(0)
  await expect(page.locator('[data-testid="surface-host"]')).toHaveAttribute('data-rail-dock', 'false')
  await expect(page.locator('.surface-host__detail-body chat-detail-view')).toBeVisible()
})

test('capsule overlay surfaces trap focus, return to the catalog and persist floating positions @chat @a11y @responsive', async ({ page }, testInfo) => {
  await seedSession(page)
  const botKeys = generateUserKeyPair()
  const source = '<template><div class="overlay-widget"><ui-text token="label"></ui-text><ui-button action="ping">Ping</ui-button></div></template><script type="module">export const getters = { label: ({ state }) => state.label ?? "Overlay Widget" }</script>'
  const meta = {
    ...BOT_META,
    displayName: 'Overlay Bot',
    handle: 'overlay-bot',
    surfaces: [
      { id: 'modal-board', kind: 'modal', scope: 'room', label: 'Modal Board' },
      { id: 'sheet-board', kind: 'sheet', scope: 'room', label: 'Sheet Board' },
      { id: 'popover-board', kind: 'popover', scope: 'room', label: 'Popover Board' },
      { id: 'floating-board', kind: 'floating', scope: 'room', label: 'Floating Board' }
    ],
    actions: [{ name: 'ping', description: 'Ping', argsSchema: { type: 'object', properties: {} } }],
    keyBundle: { version: 1, botCommandPubkey: botKeys.publicKey }
  }
  const grant = {
    ...GRANT,
    room_id: 'room-overlay-1',
    capsule_name: 'Overlay Bot',
    capsule_handle: 'overlay-bot'
  }
  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CAPABILITIES)
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/rooms$/, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'room-overlay-1', name: 'Overlay Room' })
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rooms: [{ id: 'room-overlay-1', name: 'Overlay Room', current_user_role: 'owner', metadata_version: 1 }]
      })
    })
  })
  await page.route(/\/api\/v1\/rooms\/room-overlay-1\/bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ grants: [grant] })
  }))
  await page.route(/\/api\/v1\/rooms\/room-overlay-1\/surfaces$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([])
  }))
  await page.route(/\/api\/v1\/rooms\/room-overlay-1\/sessions$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sessions: [] })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meta)
  }))
  await page.route(/\/api\/v1\/capsules\/cap-1\/versions\/1\.0\.0\/manifest$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      capsuleId: 'cap-1',
      version: '1.0.0',
      handle: 'overlay-bot',
      actions: meta.actions,
      ui: { componentTag: 'x-overlay-widget', source }
    })
  }))
  await page.route(/\/api\/v1\/surfaces\/[^/]+\/state$/, (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'surface_not_found' })
  }))

  await openApp(page, '/app/')
  const roomId = await createEmptyRoom(page, 'Overlay Room')
  expect(roomId).toBe('room-overlay-1')

  const compact = testInfo.project.name === 'mobile'
  await page.locator('chat-room-header [data-action="open-capsule-surfaces"]').click()
  const modal = page.locator('bots-capsule-surfaces-modal')
  await expect(modal).toBeVisible()

  const openKind = async (id) => {
    const button = modal.locator(`button[data-surface-id="${id}"]`)
    await expect(button).toBeVisible()
    await button.click()
    const host = modal.locator(`capsule-surface-host[surface-id="${id}"]`)
    await expect(host.locator('.capsule-surface')).toBeVisible()
    return host
  }

  const modalHost = await openKind('modal-board')
  const modalSurface = modalHost.locator('.capsule-surface')
  await expect(modalSurface).toHaveAttribute('data-kind', 'modal')
  await expect(modalSurface).toHaveAttribute('data-mode', 'modal')
  await expect(modalSurface).toHaveAttribute('role', 'dialog')
  await expect(modalSurface).toHaveAttribute('aria-modal', 'true')
  const closeButton = modalHost.locator('.capsule-surface__close')
  const actionButton = modalHost.locator('.overlay-widget ui-button button')
  await expect(closeButton).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(actionButton).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(closeButton).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(actionButton).toBeFocused()
  await audit(page, 'capsule modal surface')
  await page.keyboard.press('Escape')
  await expect(modalHost).toHaveCount(0)
  await expect(modal).toBeVisible()
  await expect(modal.locator('button[data-surface-id="modal-board"]')).toBeFocused()

  const sheetHost = await openKind('sheet-board')
  const sheetSurface = sheetHost.locator('.capsule-surface')
  await expect(sheetSurface).toHaveAttribute('data-kind', 'sheet')
  await expect(sheetSurface).toHaveAttribute('data-mode', 'sheet')
  await expect(sheetSurface).toHaveAttribute('role', 'dialog')
  await expect(sheetSurface).toHaveAttribute('aria-modal', 'true')
  await audit(page, 'capsule sheet surface')
  await page.keyboard.press('Escape')
  await expect(sheetHost).toHaveCount(0)
  await expect(modal).toBeVisible()
  await expect(modal.locator('button[data-surface-id="sheet-board"]')).toBeFocused()

  const popoverHost = await openKind('popover-board')
  const popoverSurface = popoverHost.locator('.capsule-surface')
  await expect(popoverSurface).toHaveAttribute('data-kind', 'popover')
  await expect(popoverSurface).toHaveAttribute('data-mode', 'popover')
  await expect(popoverSurface).toHaveAttribute('role', 'dialog')
  await expect(popoverSurface).not.toHaveAttribute('aria-modal', 'true')
  if (compact) {
    const popoverBox = await popoverSurface.boundingBox()
    const viewport = page.viewportSize()
    expect(popoverBox.width).toBeLessThanOrEqual(viewport.width)
  }
  await audit(page, 'capsule popover surface')
  await popoverHost.locator('.capsule-surface__close').click()
  await expect(popoverHost).toHaveCount(0)
  await expect(modal).toBeVisible()
  await expect(modal.locator('button[data-surface-id="popover-board"]')).toBeFocused()

  const floatingHost = await openKind('floating-board')
  const floatingSurface = floatingHost.locator('.capsule-surface')
  await expect(floatingSurface).toHaveAttribute('data-kind', 'floating')
  await expect(floatingSurface).toHaveAttribute('data-mode', 'floating')
  await expect(floatingSurface).toHaveAttribute('role', 'dialog')
  await expect(floatingSurface).not.toHaveAttribute('aria-modal', 'true')
  await audit(page, 'capsule floating surface')

  const before = await floatingSurface.boundingBox()
  const header = floatingHost.locator('.capsule-surface__header')
  const headerBox = await header.boundingBox()
  const startX = headerBox.x + 24
  const startY = headerBox.y + headerBox.height / 2
  const dx = compact ? 20 : 60
  const dy = 24
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + dx, startY + dy, { steps: 5 })
  await page.mouse.up()
  const dragged = await floatingSurface.boundingBox()
  expect(dragged.x).toBeGreaterThan(before.x + 5)
  expect(dragged.y).toBeGreaterThan(before.y + 5)
  expect(dragged.x).toBeLessThanOrEqual(page.viewportSize().width)
  await floatingHost.locator('.capsule-surface__close').click()
  await expect(floatingHost).toHaveCount(0)
  await expect(modal).toBeVisible()

  const reopenedHost = await openKind('floating-board')
  const reopened = reopenedHost.locator('.capsule-surface')
  await expect(reopened).toHaveCSS('position', 'fixed')
  const restored = await reopened.boundingBox()
  expect(Math.abs(restored.x - dragged.x)).toBeLessThanOrEqual(4)
  expect(Math.abs(restored.y - dragged.y)).toBeLessThanOrEqual(4)
  await page.keyboard.press('Escape')
  await expect(reopenedHost).toHaveCount(0)
  await expect(modal.locator('button[data-surface-id="floating-board"]')).toBeFocused()
})
