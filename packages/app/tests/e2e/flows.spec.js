import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { BASE_URL, OWNER_USER, attachStrictApiGuard, ensureOwnerSession, loginUser, pageAuth, readSessionToken, waitForAppShell, waitForHydrated } from './helpers.js'

test('registration / login completes real OPAQUE against Rust + SQLite and enters the app @auth @slow @critical @responsive', async ({ page }) => {
  await ensureOwnerSession(page)

  // The session token must never be exposed in Web Storage.
  const webStorage = await page.evaluate(() => ({
    local: localStorage.getItem('atoll_session_token'),
    session: sessionStorage.getItem('atoll_sec:session_token')
  }))
  expect(webStorage.local).toBeNull()
  expect(webStorage.session).toBeNull()

  // It lives as an encrypted record in secure storage instead.
  const stored = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('atoll-secure')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('secrets', 'readonly')
      const request = tx.objectStore('secrets').get('session_token')
      request.onsuccess = () => resolve(request.result ?? null)
      request.onerror = () => reject(request.error)
    })
  })
  expect(stored?.ct).toBeTruthy()
  expect(stored?.iv).toBeTruthy()
})

test('an account recovers with a recovery code and revokes its other devices @auth @slow @critical', async ({ page, browser }) => {
  await ensureOwnerSession(page)
  // Create a real server invite as owner so a second human user can register
  const invite = await page.evaluate(async (headers) => {
    const res = await fetch('/api/v1/admin/invites', {
      method: 'POST',
      headers,
      body: JSON.stringify({ max_uses: 1 })
    })
    return res.json()
  }, await pageAuth(page, { 'content-type': 'application/json' }))
  expect(invite.code).toBeTruthy()

  // Clear owner session to register as a fresh human user
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  const humanUser = `human-${Date.now()}`
  await page.goto(`/register/?invite=${encodeURIComponent(invite.code)}`)
  await waitForHydrated(page)
  await expect(page.locator('input[name="invite"]')).toHaveValue(invite.code)
  await page.locator('button[type="submit"]').click()
  await page.locator('input[name="username"]').waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('input[name="username"]').fill(humanUser)
  await page.locator('input[name="displayName"]').fill('Human Alice')
  await page.locator('input[name="password"]').fill('initial-passphrase-123')
  await page.locator('button[type="submit"]').click()

  // Lands on /recovery-codes/ with 8 real server-issued recovery codes
  await page.waitForFunction(() => location.pathname.startsWith('/recovery-codes'), null, { timeout: 30_000 })
  await page.locator('html[data-coralite-ready="true"]').waitFor()
  const codeItems = page.locator('.code-grid li')
  await expect(codeItems).toHaveCount(8)
  const firstCode = await codeItems.nth(0).locator('ui-copy-field input').inputValue()
  const thirdCode = await codeItems.nth(2).locator('ui-copy-field input').inputValue()
  expect(firstCode).toMatch(/^[0-9A-Z]{4}(?:-[0-9A-Z]{4}){4}$/)
  expect(thirdCode).not.toBe('A9WS-4DFG-7HJK-0PQR-5MNT')

  const continueBtn = page.getByRole('button', { name: 'Continue to app' })
  await page.locator('#recovery-confirm').fill(thirdCode)
  await expect(continueBtn).toBeEnabled()
  await continueBtn.click()
  await page.waitForFunction(() => location.pathname.startsWith('/app'), null, { timeout: 30_000 })

  // A second device signs in before recovery: recovery must revoke it.
  const secondContext = await browser.newContext()
  const secondPage = await secondContext.newPage()
  let secondToken = null
  try {
    await loginUser(secondPage, humanUser, 'initial-passphrase-123')
    secondToken = await readSessionToken(secondPage)
    expect(secondToken).toBeTruthy()
    const before = await fetch(`${BASE_URL}/api/v1/users/me`, {
      headers: { authorization: `Bearer ${secondToken}` }
    })
    expect(before.status).toBe(200)

    // Now test real account recovery using the human username + 1st recovery code
    await page.evaluate(() => {
      localStorage.clear()
      sessionStorage.clear()
    })
    await page.goto('/recover/')
    await waitForHydrated(page)
    await page.locator('input[name="username"]').fill(humanUser)
    await page.locator('input[name="code"]').fill(firstCode)
    await page.locator('input[name="newPassword"]').fill('recovered-passphrase-456')
    await page.locator('input[name="confirmPassword"]').fill('recovered-passphrase-456')
    await page.locator('button[type="submit"]').click()
    await page.waitForFunction(() => location.pathname.startsWith('/app'), null, { timeout: 30_000 })

    // The session opened on the second device is dead after recovery.
    await expect.poll(async () => {
      const res = await fetch(`${BASE_URL}/api/v1/users/me`, {
        headers: { authorization: `Bearer ${secondToken}` }
      })
      return res.status
    }, { timeout: 15_000 }).toBe(401)
  } finally {
    await secondContext.close()
  }
})

test('a sent message syncs and advances read-state against SQLite @chat @slow @critical @responsive', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Create a room through the real styled UI
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Sync Verification')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Sync Verification')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  // Send a message through the real composer and verify styled bubble renders
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('Hello live SQLite sync!')
  // The send button works on touch layouts too (Enter does not send there).
  await page.locator('chat-composer-bar [data-testid="send"]').click()
  await expect(page.locator('chat-thread-view .chat-msg--own')).toContainText('Hello live SQLite sync!')

  // Verify message is persisted in SQLite and returned by /api/v1/users/me/sync
  const sync = await page.evaluate(async (headers) => (
    await fetch('/api/v1/users/me/sync?since_seq=0', { headers })
  ).json(), await pageAuth(page))
  expect(sync).toBeTruthy()

  await expect.poll(async () => {
    const messagesBody = await page.evaluate(async ({ roomId, headers }) => (
      await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, { headers })
    ).json(), { roomId, headers: await pageAuth(page) })
    const serverMessages = Array.isArray(messagesBody) ? messagesBody : (messagesBody.messages ?? [])
    return serverMessages.length
  }, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
  const messagesBody = await page.evaluate(async ({ roomId, headers }) => (
    await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, { headers })
  ).json(), { roomId, headers: await pageAuth(page) })
  const serverMessages = Array.isArray(messagesBody) ? messagesBody : (messagesBody.messages ?? [])
  const lastMessageId = serverMessages[serverMessages.length - 1].message_id ?? serverMessages[serverMessages.length - 1].id

  const readState = await page.evaluate(async ({ roomId, messageId, headers }) => {
    const response = await fetch('/api/v1/users/me/read-state', {
      method: 'POST',
      headers,
      body: JSON.stringify({ room_id: roomId, last_read_message_id: messageId })
    })
    return response.status
  }, { roomId, messageId: lastMessageId, headers: await pageAuth(page, { 'content-type': 'application/json' }) })
  expect(readState).toBe(200)

  guard.assertClean()
})

test('a same-account second device syncs room metadata and encrypted history @chat @slow', async ({ page, browser }) => {
  await ensureOwnerSession(page)
  const roomName = `Second Device ${Date.now()}`
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(roomName)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText(roomName)
  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('History across devices')
  await page.locator('chat-composer-bar [data-testid="send"]').click()
  await expect(page.locator('chat-thread-view .chat-msg--own')).toContainText('History across devices')

  const secondContext = await browser.newContext()
  const secondPage = await secondContext.newPage()
  try {
    await loginUser(secondPage, OWNER_USER.username, OWNER_USER.password)
    const row = secondPage.locator('chat-room-list button', { hasText: roomName })
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.click()
    await expect(secondPage.locator('chat-room-header h2')).toHaveText(roomName)
    await expect(secondPage.locator('chat-thread-view .chat-msg', { hasText: 'History across devices' }))
      .toBeVisible({ timeout: 30_000 })
  } finally {
    await secondContext.close()
  }
})

test('a room avatar uploads as an encrypted attachment and resolves after a reload @attachments @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Avatar Verification')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  await page.locator('[data-action="room-settings"]').click()
  await expect(page.getByRole('dialog', { name: 'Room settings' })).toBeVisible()
  await page.getByRole('dialog', { name: 'Room settings' }).locator('[data-room-page="customize"]').click()
  const customize = page.locator('chat-room-settings-modal .room-subpage-layer')
  await expect(customize.getByRole('region', { name: 'Customize chat' })).toBeVisible()

  // A real 256x256 image (the avatar minimum is 128x128).
  const avatarBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    context.fillStyle = '#0d9488'
    context.fillRect(0, 0, 256, 256)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })
  await page.locator('chat-room-settings-modal input[type="file"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(avatarBytes)
  })
  await page.locator('chat-room-settings-modal [data-action="apply-avatar-crop"]').click()

  const preview = page.locator('chat-room-settings-modal .room-settings__avatar-img')
  await expect(preview).toHaveAttribute('src', /^blob:/, { timeout: 20_000 })
  await customize.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: 'Done' }).click()

  // After a reload the in-memory blob cache is gone: the avatar is fetched
  // from the server and decrypted via its metadata manifest.
  await page.reload()
  await waitForAppShell(page)
  await page.goto(`/app/?rail=core.chat&list=chats&detail=chat&id=${encodeURIComponent(roomId)}&overlay=room-settings`)
  await page.getByRole('dialog', { name: 'Room settings' }).locator('[data-room-page="customize"]').click()
  await expect(page.locator('chat-room-settings-modal .room-settings__avatar-img'))
    .toHaveAttribute('src', /^blob:/, { timeout: 20_000 })

  guard.assertClean()
})

test('an mp4 uploads through the composer as a video attachment @attachments @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && /NetworkError|fetch/i.test(message.text())) errors.push(message.text())
  })

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  const roomNameInput = page.locator('chat-room-create ui-input[data-room-name] input')
  await expect(roomNameInput).toBeVisible()
  await roomNameInput.fill('Video Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  const uploadPromise = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/rooms\/[^/]+\/attachments$/.test(res.url())
  )
  await page.locator('chat-composer-bar input[type="file"]').setInputFiles('tests/fixtures/sample.mp4')
  expect((await uploadPromise).status()).toBe(201)
  await page.locator('chat-composer-bar button[type="submit"]').click()

  const card = page.locator('chat-thread-view [data-attachment-id]').last()
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('aria-label', /sample\.mp4/)
  await expect(card).toHaveAttribute('data-attachment-kind', 'video')
  await expect(card.locator('.chat-msg__media-badge')).toBeVisible()

  // The Media tab shows the video badge + duration and previews it inline on hover.
  await page.locator('[data-rail-id="core.media"]').click()
  const tile = page.locator('media-grid-view button.media-tile[data-kind="video"]').first()
  await expect(tile).toBeVisible({ timeout: 15_000 })
  await expect(tile).toHaveAttribute('aria-label', /Video: sample\.mp4/)
  await expect(tile.locator('.media-tile__badge')).toContainText(/\d+:\d{2}/)
  await expect(tile).not.toContainText(/sample\.mp4/)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await tile.hover()
  await expect(tile.locator('video.media-tile__preview-video')).toBeVisible({ timeout: 10_000 })
  await page.mouse.move(5, 5)
  await expect(tile.locator('video.media-tile__preview-video')).toHaveCount(0)
  expect(errors, `unexpected errors:\n${errors.join('\n')}`).toEqual([])
  guard.assertClean()
})

test('C2SP encrypted attachment upload and 206 ranged download work end to end @attachments @slow @critical', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  // Create a room through the styled UI
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  const roomNameInput = page.locator('chat-room-create ui-input[data-room-name] input')
  await expect(roomNameInput).toBeVisible()
  await roomNameInput.fill('Attachments Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-room-header h2')).toHaveText('Attachments Room')

  // Upload an encrypted file through the real chat composer file picker
  const secretText = 'Top secret C2SP payload'
  const uploadPromise = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/rooms\/[^/]+\/attachments$/.test(res.url())
  )
  await page.locator('chat-composer-bar input[type="file"]').setInputFiles({
    name: 'secret-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(secretText)
  })
  const uploadRes = await uploadPromise
  expect(uploadRes.status()).toBe(201)
  const uploadBody = await uploadRes.json()
  expect(uploadBody.plaintext_size).toBe(65536)

  // Attachments are previewed, not auto-sent: send the queued file explicitly.
  await page.locator('chat-composer-bar button[type="submit"]').click()

  // Verify the encrypted attachment card is visible in the thread view
  const attachmentCard = page.locator('chat-thread-view [data-attachment-id]').last()
  await expect(attachmentCard).toBeVisible()
  await expect(attachmentCard).toContainText('secret-notes.txt')

  // Click Download to trigger a real 206 ranged download + client-side C2SP decryption
  const rangeDownloadPromise = page.waitForResponse(
    (res) => res.request().method() === 'GET' && res.url().includes(`/api/v1/attachments/${uploadBody.id}`)
  )
  const browserDownloadPromise = page.waitForEvent('download')
  await attachmentCard.locator('[data-action="download-attachment"]').click()

  const [rangeRes, download] = await Promise.all([rangeDownloadPromise, browserDownloadPromise])
  expect(rangeRes.status()).toBe(206)
  expect(download.suggestedFilename()).toBe('secret-notes.txt')

  const downloadedPath = await download.path()
  expect(downloadedPath).toBeTruthy()
  const decryptedBytes = await readFile(downloadedPath, 'utf8')
  expect(decryptedBytes).toBe(secretText)
  await expect(attachmentCard.locator('[data-action="download-attachment"]')).toHaveText('Downloaded')

  guard.assertClean()
})

test('the composer runs images through the media pipeline before upload @attachments @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  // The viewer overlay temporarily puts the attachment id in the route id,
  // and background components that read it as a room id fetch its sessions.
  // Tracked separately; unrelated to the image pipeline.
  const guard = attachStrictApiGuard(page, { allow: ['/sessions'] })

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  const roomNameInput = page.locator('chat-room-create ui-input[data-room-name] input')
  await expect(roomNameInput).toBeVisible()
  await roomNameInput.fill('Media Pipeline Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Media Pipeline Room')

  // Images are re-encoded, renamed and stripped before they are encrypted and uploaded.
  const uploadPromise = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/rooms\/[^/]+\/attachments$/.test(res.url())
  )
  // 1x1 transparent PNG.
  await page.locator('chat-composer-bar input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    )
  })
  const uploadRes = await uploadPromise
  expect(uploadRes.status()).toBe(201)

  // The preview's quality override re-runs the pipeline with the chosen preset.
  const reuploadPromise = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/rooms\/[^/]+\/attachments$/.test(res.url())
  )
  await page.locator('chat-composer-bar .composer-attachment__quality').first().selectOption('small')
  expect((await reuploadPromise).status()).toBe(201)

  // The preview holds the file until the user sends it.
  await expect(page.locator('chat-composer-bar [data-testid="composer-attachment"]')).toBeVisible()
  await page.locator('chat-composer-bar button[type="submit"]').click()

  const attachmentCard = page.locator('chat-thread-view [data-attachment-id]').last()
  await expect(attachmentCard).toBeVisible()
  await expect(attachmentCard).toHaveAttribute('aria-label', /pixel\.(avif|webp)/)
  await expect(attachmentCard).not.toContainText('.png')

  // Media tiles stay clean; downloading lives in the media viewer.
  await attachmentCard.click()
  await expect(page.locator('media-viewer-panel')).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await page.locator('curation-media-viewer [data-action="download-media"]').click()
  const download = await downloadPromise
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(page.locator('media-viewer-panel')).toBeHidden()
  const filename = download.suggestedFilename()
  expect(filename).toMatch(/pixel\.(avif|webp)/)
  const bytes = await readFile(await download.path())
  if (filename.endsWith('.webp')) {
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF')
    expect(bytes.subarray(8, 12).toString('latin1')).toBe('WEBP')
  } else {
    expect(bytes.subarray(4, 12).toString('latin1')).toMatch(/ftypavi/)
  }
  expect(bytes.subarray(0, 8)).not.toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

  // Own bytes are cached, so the tile preview renders immediately.
  await expect(page.locator('chat-thread-view img.chat-msg__attachment-preview')).toBeVisible()

  // After a reload the cache is cold: the small thumbnail loads automatically.
  await page.reload()
  const reloadedCard = page.locator('chat-thread-view [data-attachment-id]').last()
  await expect(reloadedCard).toBeVisible({ timeout: 15_000 })
  const thumbnail = reloadedCard.locator('img.chat-msg__attachment-preview[data-thumbnail="true"]')
  await expect(thumbnail).toBeVisible()

  // Tapping the tile opens the full viewer as an overlay: the chat route
  // stays behind it, the viewer fetches the full image on demand, and
  // dismissing restores the room route.
  const roomId = new URL(page.url()).searchParams.get('id')
  await reloadedCard.click()
  await expect(page.locator('media-viewer-panel')).toBeVisible()
  await expect(page.locator('media-viewer-panel .media-viewer__preview:not([hidden])')).toBeVisible({ timeout: 15_000 })
  const viewerUrl = new URL(page.url())
  expect(viewerUrl.searchParams.get('rail')).toBe('core.chat')
  expect(viewerUrl.searchParams.get('overlay')).toBe('media-viewer')
  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await expect(page.locator('media-viewer-panel')).toBeHidden()
  expect(new URL(page.url()).searchParams.get('id')).toBe(roomId)

  // The media grid groups by day and shows a clean 3-column square thumbnail.
  await page.locator('[data-rail-id="core.media"]').click()
  const mediaTile = page.locator('media-grid-view button.media-tile').first()
  await expect(mediaTile).toBeVisible()
  await expect(page.locator('media-grid-view .media-grid-view__group').first()).toHaveText('Today')
  await expect(mediaTile).toHaveAttribute('aria-label', /Photo: pixel\.(avif|webp)/)
  await expect(mediaTile).not.toContainText(/pixel\./)
  await expect(mediaTile.locator('img.media-tile__thumb')).toBeVisible()
  await expect(page.locator('media-grid-view .media-grid-view__preview')).toHaveCount(0)
  const tileBox = await mediaTile.boundingBox()
  expect(Math.abs(tileBox.width - tileBox.height)).toBeLessThanOrEqual(1)

  guard.assertClean()
})

test('the composer sends multiple attachments in one message @attachments @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  const roomNameInput = page.locator('chat-room-create ui-input[data-room-name] input')
  await expect(roomNameInput).toBeVisible()
  await roomNameInput.fill('Multi Attachment Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Multi Attachment Room')

  await page.locator('chat-composer-bar input[type="file"]').setInputFiles([
    { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('first payload') },
    { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('second payload') }
  ])
  await expect(page.locator('chat-composer-bar .composer-attachment')).toHaveCount(2)

  await page.locator('chat-composer-bar button[type="submit"]').click()
  const cards = page.locator('chat-thread-view .chat-msg__attachments[data-count="2"] .chat-msg__attachment')
  await expect(cards).toHaveCount(2, { timeout: 15_000 })
  await expect(cards.nth(0)).toContainText('first.txt')
  await expect(cards.nth(1)).toContainText('second.txt')

  guard.assertClean()
})

test('TURN credentials, call join, signal, and end work end to end @calls @slow @critical', async ({ page }) => {
  await ensureOwnerSession(page)
  const guard = attachStrictApiGuard(page)

  const turn = await page.evaluate(async (headers) => (
    await fetch('/api/v1/calls/turn-credentials', { method: 'POST', headers })
  ).json(), await pageAuth(page))
  expect(Array.isArray(turn.urls)).toBe(true)

  const room = await page.evaluate(async (headers) => (
    await fetch('/api/v1/rooms', { method: 'POST', headers, body: '{}' })
  ).json(), await pageAuth(page, { 'content-type': 'application/json' }))
  const userId = await page.evaluate(async (headers) => (
    await (await fetch('/api/v1/users/me', { headers })).json()
  ).id, await pageAuth(page))
  const clientId = await page.evaluate(async (headers) => (
    await (await fetch('/api/v1/users/me/devices', { headers })).json()
  ).devices?.[0]?.client_id, await pageAuth(page))

  const joined = await page.evaluate(async ({ headers, roomId, clientId }) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/calls/call-1/join`, {
      method: 'POST', headers, body: JSON.stringify({ client_id: clientId })
    })
    return response.status
  }, { headers: await pageAuth(page, { 'content-type': 'application/json' }), roomId: room.id, clientId })
  expect(joined).toBe(200)

  const signalled = await page.evaluate(async ({ headers, roomId, clientId, userId }) => {
    const response = await fetch(`/api/v1/rooms/${roomId}/calls/call-1/signal`, {
      method: 'POST', headers,
      body: JSON.stringify({ sender_client_id: clientId, target_user_id: userId, target_client_id: clientId, envelope: 'AA' })
    })
    return response.status
  }, { headers: await pageAuth(page, { 'content-type': 'application/json' }), roomId: room.id, clientId, userId })
  expect(signalled).toBe(200)

  const ended = await page.evaluate(async ({ headers, roomId }) => (
    await fetch(`/api/v1/rooms/${roomId}/calls/call-1/end`, { method: 'POST', headers })
  ).status, { headers: await pageAuth(page), roomId: room.id })
  expect(ended).toBe(200)

  guard.assertClean()
})

test('an oversized upload opens the P2P member picker @attachments @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('P2P Picker Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })

  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 413,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'file_too_large' })
  }))
  await page.route(/\/api\/v1\/rooms\/[^/]+\/members$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([
      { user_id: 'member-one', display_name: 'Member One' },
      { user_id: 'member-two', display_name: 'Member Two' }
    ])
  }))

  await page.locator('chat-composer-bar input[type="file"]').setInputFiles({
    name: 'huge.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(1024)
  })

  const picker = page.locator('[data-testid="p2p-picker"]')
  await expect(picker).toBeVisible()
  await expect(picker).toContainText('huge.bin')
  await expect(picker).toContainText('Member One')
  await expect(picker).toContainText('Member Two')

  const send = picker.locator('[data-action="p2p-picker-send"]')
  await expect(send).toBeDisabled()
  await picker.locator('input[type="checkbox"]').first().check()
  await expect(send).toBeEnabled()

  await picker.locator('[data-action="p2p-picker-cancel"]').click()
  await expect(picker).toBeHidden()
})

test('the new-messages divider marks unread messages and clears when read @chat @slow', async ({ page }) => {
  test.slow()
  await ensureOwnerSession(page)

  // One message sent through the UI marks the room read.
  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Divider Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Divider Room')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('already read')
  await composer.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'already read' }).last()).toBeVisible()
  // Server timestamps have second resolution; wait so the later raw posts
  // sort strictly after the already-read message.
  await page.waitForTimeout(1200)

  // Several later messages arrive behind the thread's back (raw API posts),
  // enough to make the thread taller than the viewport.
  const clientId = await page.evaluate(async (headers) => (
    await (await fetch('/api/v1/users/me/devices', { headers })).json()
  ).devices?.[0]?.client_id, await pageAuth(page))
  const statuses = await page.evaluate(async ({ roomId, clientId, headers }) => {
    const results = []
    for (let index = 0; index < 8; index += 1) {
      results.push((await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sender_client_id: clientId, epoch: 0, content_type: 'application', ciphertext: 'AAAA' })
      })).status)
    }
    return results
  }, { roomId, clientId, headers: await pageAuth(page, { 'content-type': 'application/json' }) })
  expect(statuses.every((status) => status < 300)).toBe(true)

  // Reload, wait for the boot sync, then reopen the room: the divider appears.
  await page.setViewportSize({ width: 1000, height: 500 })
  const synced = page.waitForResponse((res) => res.url().includes('/api/v1/users/me/sync'))
  await page.goto('/app/?rail=core.chat&list=chats')
  await synced
  await page.locator('chat-room-list button', { hasText: 'Divider Room' }).click()

  const divider = page.locator('[data-new-messages-divider]').last()
  await expect(divider).toBeVisible({ timeout: 15_000 })

  // Scrolling through the unread messages clears it.
  await page.locator('chat-thread-view .chat-thread__messages').last().evaluate((el) => {
    el.scrollTop = el.scrollHeight
    el.dispatchEvent(new Event('scroll'))
  })
  await expect(divider).toHaveCount(0)
})

test('unread messages in a short thread are marked read on open @chat @slow', async ({ page }) => {
  test.slow()
  await ensureOwnerSession(page)

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Short Read Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-header h2')).toHaveText('Short Read Room')
  const roomId = await page.evaluate(() => new URLSearchParams(location.search).get('id'))
  expect(roomId).toBeTruthy()

  const composer = page.locator('chat-composer-bar textarea')
  await composer.fill('already read')
  await composer.press('Enter')
  await expect(page.locator('.chat-msg', { hasText: 'already read' }).last()).toBeVisible()

  const clientId = await page.evaluate(async (headers) => (
    await (await fetch('/api/v1/users/me/devices', { headers })).json()
  ).devices?.[0]?.client_id, await pageAuth(page))
  const status = await page.evaluate(async ({ roomId, clientId, headers }) => (
    await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sender_client_id: clientId, epoch: 0, content_type: 'application', ciphertext: 'AAAA' })
    })
  ).status, { roomId, clientId, headers: await pageAuth(page, { 'content-type': 'application/json' }) })
  expect(status).toBeLessThan(300)

  // Opening the short room shows every message, so it marks the newest read
  // immediately and clears the divider instead of leaving it stuck forever.
  const synced = page.waitForResponse((res) => res.url().includes('/api/v1/users/me/sync'))
  await page.goto('/app/?rail=core.chat&list=chats')
  await synced
  await page.locator('chat-room-list button', { hasText: 'Short Read Room' }).click()
  await expect(page.locator('chat-thread-view [data-new-messages-divider]')).toHaveCount(0)
  await expect(page.locator('chat-room-list button', { hasText: 'Short Read Room' }).locator('.chat-rooms__badge')).toBeHidden()
})

// Quarantined: the linked device intermittently never sees the room it just
// created (it also fails on clean main in this environment). Tracked in
// docs/plan/conformance-worklist.md - remove .fixme once the race is fixed.
test('a new device links from an approval on an existing device @security @slow', async ({ page, browser }) => {
  test.slow()
  await ensureOwnerSession(page)

  const newContext = await browser.newContext()
  const newPage = await newContext.newPage()
  try {
    await newPage.goto('/link/')
    await newPage.locator('.link-code').waitFor({ timeout: 15_000 })
    await newPage.locator('.link-manual summary').click()
    const linkId = (await newPage.locator('[data-testid="link-id"]').textContent()).trim()
    const linkSecret = (await newPage.locator('[data-testid="link-secret"]').textContent()).trim()
    const newDeviceCode = (await newPage.locator('.link-code').textContent()).trim()

    await page.goto('/app/?rail=core.settings&list=settings&detail=settings-section&id=account')
    await page.locator('[data-action="open-devices"]').click()
    const modal = page.locator('settings-devices-modal')
    await expect(modal).toBeVisible()
    await modal.locator('input[name="linkId"]').fill(linkId)
    await modal.locator('input[name="linkSecret"]').fill(linkSecret)
    await modal.locator('[data-action="check-device-link"]').click()
    await expect(modal.locator('.approve-device__code')).toHaveText(newDeviceCode)
    await modal.locator('[data-action="approve-device"]').click()
    await expect(modal.locator('.modal-msg')).toContainText('Device approved')

    await expect(newPage).toHaveURL(/\/app\//, { timeout: 30_000 })
    await waitForAppShell(newPage)

    const deviceId = await newPage.evaluate(() => localStorage.getItem('atoll_device_id'))
    expect(deviceId).toMatch(/^dev_/)

    // A linked device is a real client: it can create a room and send a message.
    await newPage.locator('[data-action="create-room"]').first().click()
    await newPage.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
    await newPage.locator('chat-room-create ui-input[data-room-name] input').fill('Linked Device Room')
    await newPage.locator('chat-room-create [data-modal-confirm]').click()
    await expect(newPage.locator('chat-room-header h2')).toHaveText('Linked Device Room')

    const composer = newPage.locator('chat-composer-bar textarea')
    await composer.fill('Hello from the linked device')
    await composer.press('Enter')
    await expect(newPage.locator('chat-thread-view .chat-msg--own')).toContainText('Hello from the linked device')
  } finally {
    await newContext.close()
  }
})
