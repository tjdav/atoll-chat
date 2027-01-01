import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { bytesToBase64Url, encryptAttachment } from '../src/lib/c2sp.js'

const DIST = fileURLToPath(new URL('../dist', import.meta.url))
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2'
}

const startFixtureServer = async (ciphertext) => {
  const requests = []
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const match = /^\/api\/v1\/attachments\/([^/]+)$/.exec(url.pathname)
      if (match && req.method === 'GET') {
        const id = decodeURIComponent(match[1])
        const range = req.headers.range ?? ''
        requests.push({ id, range })
        const bytes = /^bytes=(\d+)-(\d+)$/.exec(range)
        if (!bytes) {
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': String(ciphertext.byteLength)
          }).end(Buffer.from(ciphertext))
          return
        }
        const start = Number(bytes[1])
        const end = Math.min(Number(bytes[2]), ciphertext.byteLength - 1)
        const slice = ciphertext.slice(start, end + 1)
        res.writeHead(206, {
          'content-type': 'application/octet-stream',
          'content-length': String(slice.byteLength),
          'content-range': `bytes ${start}-${end}/${ciphertext.byteLength}`
        }).end(Buffer.from(slice))
        return
      }
      if (url.pathname.startsWith('/api/')) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
        return
      }
      let relative = decodeURIComponent(url.pathname)
      if (relative.endsWith('/')) relative += 'index.html'
      const target = path.resolve(DIST, relative.replace(/^\/+/, ''))
      if (!target.startsWith(DIST)) {
        res.writeHead(403).end('forbidden')
        return
      }
      let info = null
      try { info = await stat(target) } catch {}
      if (!info || !info.isFile()) {
        res.writeHead(404).end('not found')
        return
      }
      const body = await readFile(target)
      res.writeHead(200, {
        'content-type': MIME[path.extname(target)] ?? 'application/octet-stream',
        'content-length': String(body.byteLength)
      }).end(body)
    } catch (error) {
      res.writeHead(500).end(String(error?.message || error))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

const buildAdaptiveFixture = async ({ primary = {}, variantPresets = ['small', 'balanced'], variantOverrides = {} } = {}) => {
  const video = await readFile(new URL('./fixtures/sample.mp4', import.meta.url))
  const plaintext = new Uint8Array(video.byteLength + 600_000)
  plaintext.set(video)
  for (let i = video.byteLength; i < plaintext.byteLength; i += 1) plaintext[i] = (i * 13) & 0xff
  const encrypted = await encryptAttachment(plaintext, { roomId: 'general', purpose: 'message' })
  const inputKey = bytesToBase64Url(encrypted.inputKey)
  const encryptedSize = encrypted.paddedSize + 56 + 16 * Math.ceil(encrypted.paddedSize / 16384)
  const variant = (preset) => ({
    preset,
    serverAttachmentId: `serv-${preset}`,
    inputKey,
    size: plaintext.byteLength,
    originalPlaintextSize: plaintext.byteLength,
    paddedSize: encrypted.paddedSize,
    encryptedSize,
    mimeType: 'video/mp4',
    videoCodec: 'avc',
    audioCodec: 'aac',
    encrypted: true,
    ...(variantOverrides[preset] ?? {})
  })
  const item = {
    id: 'att-adaptive-1',
    name: 'adaptive.mp4',
    mimeType: 'video/mp4',
    size: plaintext.byteLength,
    duration: 10,
    thumbnailData: null,
    thumbnailMimeType: null,
    serverAttachmentId: 'serv-high',
    inputKey,
    paddedSize: encrypted.paddedSize,
    roomId: 'general',
    messageId: 'seed-msg-adaptive-1',
    sender: 'You',
    createdAt: Date.now(),
    videoPreset: 'high',
    videoCodec: 'avc',
    audioCodec: 'aac',
    variants: variantPresets.map(variant),
    ...primary
  }
  return { ciphertext: encrypted.ciphertext, item }
}

const openAdaptiveViewer = async (page, { connection, fixtureOptions = {}, init = null }) => {
  const { ciphertext, item } = await buildAdaptiveFixture(fixtureOptions)
  const fixture = await startFixtureServer(ciphertext)
  try {
    if (typeof init === 'function') await page.addInitScript(init)
    await page.addInitScript((network) => {
      Object.defineProperty(navigator, 'connection', { configurable: true, value: network })
      if (sessionStorage.getItem('atoll_test_token_seeded')) return
      sessionStorage.setItem('atoll_test_token_seeded', '1')
      localStorage.setItem('atoll_session_token', 'test-session-token')
    }, connection)
    await page.goto(`${fixture.baseUrl}/app/?rail=core.media&list=media&detail=media-viewer`)
    await page.waitForSelector('html[data-coralite-ready="true"]', { timeout: 15_000 })
    await page.waitForFunction(() => Boolean(document.querySelector('surface-host')?._resolvedClientContext), null, { timeout: 15_000 })
    await page.evaluate(async (entry) => {
      const ctx = document.querySelector('surface-host')._resolvedClientContext
      const userId = ctx.auth.session()?.user_id ?? '__anon__'
      const sqlite = await ctx.storage.openSqlite(userId)
      const curation = await ctx.storage.openCuration(userId)
      const now = Date.now()
      await sqlite.repos.rooms.upsert({
        room_id: 'general',
        name: 'general',
        created_at: now,
        updated_at: now
      })
      await sqlite.repos.messages.upsert({
        message_id: entry.messageId,
        room_id: entry.roomId,
        sender_id: 'user-test',
        sender_type: 'user',
        epoch: 0,
        seq: 0,
        content_type: 'application',
        ciphertext: new Uint8Array(),
        plaintext: entry.name,
        reply_to: null,
        edit_of: null,
        edit_sequence: 0,
        send_state: 'sent',
        created_at: entry.createdAt
      })
      await curation.put('attachments', entry.id, entry)
    }, item)
    await page.reload()
    await page.waitForSelector('html[data-coralite-ready="true"]', { timeout: 15_000 })
    await page.waitForSelector('media-grid-view [data-ready="true"]', { timeout: 15_000 })
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 15_000 })
    return fixture
  } catch (error) {
    await fixture.close()
    throw error
  }
}

test('video viewer auto picks high, downshifts in place on stall, and keeps manual quality preference @curation', async ({ page }) => {
  const fixture = await openAdaptiveViewer(page, {
    connection: { type: 'wifi', downlink: 100, effectiveType: '4g' }
  })
  try {
    const tile = page.locator('media-grid-view button.media-tile[data-kind="video"]')
    await expect(tile).toHaveCount(1)
    await tile.click()
    const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    const quality = page.locator('media-viewer-panel .media-viewer__quality')
    await expect(video).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => fixture.requests.some((entry) => entry.id === 'serv-high')).toBe(true)
    await expect(quality).toBeVisible()
    await expect(quality).toHaveValue('auto')
    await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)
    await page.evaluate(() => {
      document.querySelector('media-viewer-panel video.media-viewer__preview').dispatchEvent(new Event('waiting'))
    })
    await expect.poll(() => fixture.requests.some((entry) => entry.id === 'serv-balanced'), { timeout: 10_000 }).toBe(true)
    await expect(quality).toBeEnabled()
    await quality.selectOption('small')
    await expect.poll(() => fixture.requests.some((entry) => entry.id === 'serv-small'), { timeout: 10_000 }).toBe(true)
    expect(await page.evaluate(() => localStorage.getItem('atoll.videoQuality'))).toBe('small')
  } finally {
    await fixture.close()
  }
})

test('video viewer auto starts at the lowest rendition on a cellular connection @curation @responsive', async ({ page }) => {
  const fixture = await openAdaptiveViewer(page, {
    connection: { type: 'cellular', downlink: 100, effectiveType: '4g' }
  })
  try {
    await page.locator('media-grid-view button.media-tile[data-kind="video"]').click()
    const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    await expect(video).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => fixture.requests.some((entry) => entry.id === 'serv-small')).toBe(true)
    expect(fixture.requests.some((entry) => entry.id === 'serv-high')).toBe(false)
    await expect(page.locator('media-viewer-panel .media-viewer__quality')).toHaveValue('auto')
  } finally {
    await fixture.close()
  }
})


test('video viewer skips codecs the device reports unsupported @curation', async ({ page }) => {
  const fixture = await openAdaptiveViewer(page, {
    connection: { type: 'wifi', downlink: 100, effectiveType: '4g' },
    fixtureOptions: {
      variantOverrides: {
        balanced: { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' },
        small: { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' }
      }
    },
    init: () => {
      const original = HTMLVideoElement.prototype.canPlayType
      HTMLVideoElement.prototype.canPlayType = function (type) {
        if (String(type).includes('vp9') || String(type).includes('vp09')) return ''
        return original.call(this, type)
      }
    }
  })
  try {
    await page.locator('media-grid-view button.media-tile[data-kind="video"]').click()
    const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    const quality = page.locator('media-viewer-panel .media-viewer__quality')
    await expect(video).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => fixture.requests.some((entry) => entry.id === 'serv-high')).toBe(true)
    await expect(quality).toBeVisible()
    await quality.selectOption('small')
    await page.waitForTimeout(300)
    expect(fixture.requests.some((entry) => entry.id === 'serv-balanced' || entry.id === 'serv-small')).toBe(false)
  } finally {
    await fixture.close()
  }
})

test('video viewer selects a playable variant when the primary codec is unsupported @curation', async ({ page }) => {
  const fixture = await openAdaptiveViewer(page, {
    connection: { type: 'wifi', downlink: 100, effectiveType: '4g' },
    fixtureOptions: {
      primary: { videoCodec: 'hevc', audioCodec: 'aac' },
      variantPresets: ['balanced'],
      variantOverrides: {
        balanced: { mimeType: 'video/mp4', videoCodec: 'avc', audioCodec: 'aac' }
      }
    },
    init: () => {
      const original = HTMLVideoElement.prototype.canPlayType
      HTMLVideoElement.prototype.canPlayType = function (type) {
        if (String(type).includes('hvc1') || String(type).includes('hev1')) return ''
        return original.call(this, type)
      }
    }
  })
  try {
    await page.locator('media-grid-view button.media-tile[data-kind="video"]').click()
    const video = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    await expect(video).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => fixture.requests.some((entry) => entry.id === 'serv-balanced')).toBe(true)
    expect(fixture.requests.some((entry) => entry.id === 'serv-high')).toBe(false)
    await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false)
  } finally {
    await fixture.close()
  }
})
