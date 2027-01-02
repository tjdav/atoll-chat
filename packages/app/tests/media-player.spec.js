import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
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

const createRoom = async (page, name) => {
  await page.locator('[data-action="create-room"]').click()
  await expect(page.locator('chat-room-create ui-modal [role="dialog"]')).toBeVisible()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill(name)
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
}

test('media viewer audio uses the Solar player transport and keyboard shortcuts @curation @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await seedMessageAttachments(page, [
    { name: 'memo.wav', mimeType: 'audio/wav', buffer: wavBuffer(10) },
    { name: 'neighbour.png', mimeType: 'image/png', buffer: TINY_PNG }
  ])
  const viewer = page.locator('media-viewer-panel .media-viewer')
  await page.locator('media-grid-view button.media-tile[data-kind="audio"]').click()
  await expect(viewer).toBeVisible()
  const player = page.locator('curation-media-viewer ui-media-player.media-viewer__audio-player .ui-player')
  await expect(player).toBeVisible()
  const audio = page.locator('curation-media-viewer audio.media-viewer__preview')
  await expect(audio).not.toHaveAttribute('controls', /.*/)
  await expect(player.locator('.ui-player__mark ui-icon')).toHaveAttribute('name', 'music-note')

  const playBtn = player.locator('[data-action="player-play"]')
  const muteBtn = player.locator('[data-action="player-mute"]')
  const seek = player.locator('.ui-player__seek')
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('name', 'play')
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('variant', 'bold-duotone')
  await expect(playBtn).toHaveAttribute('aria-label', 'Play')
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('name', 'volume-loud')
  await expect(player.locator('[data-action="player-fullscreen"]')).toBeHidden()
  await expect.poll(async () => player.locator('.ui-player__time').textContent()).toBe('0:00 / 0:10')

  const navIcons = await page.locator('curation-media-viewer .media-viewer__nav ui-icon').evaluateAll((icons) =>
    icons.map((icon) => icon.getAttribute('name'))
  )
  expect(navIcons).toContain('alt-arrow-left')
  expect(navIcons).toContain('alt-arrow-right')
  expect(await page.locator('curation-media-viewer .media-viewer__nav').evaluateAll((buttons) =>
    buttons.map((button) => button.textContent.trim())
  )).toEqual(['', ''])

  await playBtn.click()
  await expect.poll(() => audio.evaluate((el) => el.paused)).toBe(false)
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('name', 'pause')
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('variant', 'bold')
  await expect(playBtn).toHaveAttribute('aria-label', 'Pause')

  await playBtn.press('k')
  await expect.poll(() => audio.evaluate((el) => el.paused)).toBe(true)
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('name', 'play')
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('variant', 'bold-duotone')

  await playBtn.press('m')
  await expect.poll(() => audio.evaluate((el) => el.muted)).toBe(true)
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('name', 'volume-cross')
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('variant', 'bold')
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'true')
  await muteBtn.press('m')
  await expect.poll(() => audio.evaluate((el) => el.muted)).toBe(false)
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('name', 'volume-loud')
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('variant', 'bold-duotone')

  await seek.focus()
  await seek.press('ArrowRight')
  await expect.poll(() => audio.evaluate((el) => el.currentTime)).toBeGreaterThanOrEqual(4.5)
  await expect(seek).toHaveAttribute('aria-valuetext', /0:0[5-9]|0:10/)

  await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
  await page.locator('media-grid-view button.media-tile[data-kind="photo"]').click()
  await expect(viewer).toBeVisible()
  await expect(page.locator('curation-media-viewer .media-viewer__zoom-btn ui-icon').first()).toHaveAttribute('name', 'minus-circle')
  await expect(page.locator('curation-media-viewer .media-viewer__zoom-btn ui-icon').last()).toHaveAttribute('name', 'add-circle')
})

test('media viewer video player keeps custom controls, buffering and surface tap @curation @responsive', async ({ page }) => {
  await openApp(page, '/app/?rail=core.media&list=media&detail=media-viewer')
  await expect(page.locator('html')).toHaveAttribute('data-coralite-ready', 'true')
  await expect(page.locator('media-grid-view [data-ready="true"]')).toBeVisible({ timeout: 15_000 })
  await seedMessageAttachments(page, [
    { name: 'sample.mp4', mimeType: 'video/mp4', buffer: await readFile('tests/fixtures/sample.mp4') }
  ])
  await page.locator('media-grid-view button.media-tile[data-kind="video"]').click()
  const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
  await expect(video).toBeVisible({ timeout: 15_000 })
  const player = page.locator('media-viewer-panel ui-media-player.media-viewer__video-player')
  const controls = player.locator('.ui-player__controls')
  await expect(controls).toBeVisible()
  await expect(video).not.toHaveAttribute('controls', /.*/)
  const playBtn = controls.locator('[data-action="player-play"]')
  const fullscreenBtn = controls.locator('[data-action="player-fullscreen"]')
  await expect(fullscreenBtn).toBeVisible()
  await expect(fullscreenBtn.locator('ui-icon')).toHaveAttribute('name', 'maximize-square')
  await expect(controls.locator('select.media-viewer__quality')).toHaveCount(1)
  await expect(player.locator('[data-action="player-mute"]')).toBeVisible()
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)

  // Tapping the video surface toggles playback; the button does too.
  await video.click()
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(true)
  await playBtn.click()
  await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)

  // Buffering swaps the primary glyph for the Solar loader while playing.
  await video.evaluate(async (el) => {
    el.currentTime = 0
    await el.play().catch(() => {})
    el.dispatchEvent(new Event('waiting'))
  })
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('name', 'loader')
  await expect(playBtn).toHaveAttribute('aria-label', 'Buffering')
  await video.evaluate((el) => el.dispatchEvent(new Event('playing')))
  await expect(playBtn.locator('ui-icon')).toHaveAttribute('name', 'pause')

  const muteBtn = controls.locator('[data-action="player-mute"]')
  await muteBtn.click()
  await expect.poll(() => video.evaluate((el) => el.muted)).toBe(true)
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('name', 'volume-cross')
  await muteBtn.click()
  await expect.poll(() => video.evaluate((el) => el.muted)).toBe(false)
  await expect(muteBtn.locator('ui-icon')).toHaveAttribute('name', 'volume-loud')

  const sizes = await controls.locator('button').evaluateAll((buttons) => buttons
    .filter((button) => !button.hidden)
    .map((button) => {
      const rect = button.getBoundingClientRect()
      return { width: rect.width, height: rect.height }
    }))
  for (const size of sizes) {
    expect(size.width).toBeGreaterThanOrEqual(44)
    expect(size.height).toBeGreaterThanOrEqual(44)
  }
})

test('chat audio attachments and recorder preview use the compact inline player @chat @attachments @responsive', async ({ page }) => {
  await openApp(page, '/app/')
  await page.route(/\/api\/v1\/rooms\/[^/]+\/attachments$/, (route) => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'att-player-audio' })
  }))
  let messageCount = 0
  await page.route(/\/api\/v1\/rooms\/[^/]+\/messages$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (route.request().postDataJSON()?.silent) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    messageCount += 1
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ message_id: `msg-player-${messageCount}`, epoch: 1, seq: messageCount })
    })
  })
  await createRoom(page, 'Player Audio Room')
  const fileInput = page.locator('chat-composer-bar input[type="file"]')
  await fileInput.setInputFiles([{ name: 'memo.wav', mimeType: 'audio/wav', buffer: wavBuffer(2) }])
  await expect(page.locator('chat-composer-bar .composer-attachment[data-status="ready"]')).toHaveCount(1, { timeout: 15_000 })
  await page.locator('chat-composer-bar button[type="submit"]').click()
  const message = page.locator('chat-thread-view .chat-msg').last()
  await expect(message).toBeVisible({ timeout: 15_000 })
  const card = message.locator('.chat-msg__attachment')
  await expect(card).toContainText('memo.wav')
  const load = card.locator('[data-action="load-preview"]')
  if (await load.isVisible().catch(() => false)) await load.click()
  const player = card.locator('ui-media-player.chat-msg__attachment-player')
  await expect(player).toBeVisible({ timeout: 15_000 })
  await expect(player).toHaveAttribute('compact', '')
  await expect(player).toHaveAttribute('bare', '')
  await expect(player).toHaveAttribute('inherit', '')
  await expect(player.locator('audio')).not.toHaveAttribute('controls', /.*/)
  await expect(player.locator('[data-action="player-mute"]')).toBeHidden()
  await expect(player.locator('[data-action="player-fullscreen"]')).toBeHidden()
  const infoBox = await card.locator('.chat-msg__attachment-info').boundingBox()
  const playerBox = await player.boundingBox()
  expect(playerBox.y).toBeGreaterThanOrEqual(infoBox.y + infoBox.height - 1)

  const playBtn = player.locator('[data-action="player-play"]')
  await playBtn.click()
  await expect.poll(() => player.locator('audio').evaluate((el) => el.paused)).toBe(false)
  await playBtn.click()
  await expect.poll(() => player.locator('audio').evaluate((el) => el.paused)).toBe(true)

  // Recorder preview uses the same compact player inside its floating bar.
  await page.locator('chat-composer-bar button[type="submit"]').click()
  await expect(page.locator('[data-action="stop-voice"]')).toBeVisible()
  await page.waitForTimeout(700)
  await page.locator('[data-action="stop-voice"]').click()
  const recorder = page.locator('chat-voice-recorder ui-media-player.voice__player')
  await expect(recorder).toBeVisible()
  await expect(recorder).toHaveAttribute('compact', '')
  await expect(recorder).toHaveAttribute('bare', '')
  await expect(recorder.locator('audio')).not.toHaveAttribute('controls', /.*/)
  await expect(recorder.locator('.ui-player__seek')).toBeVisible()
  await page.locator('[data-action="discard-voice"]').click()
})
