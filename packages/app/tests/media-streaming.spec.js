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
  '.avif': 'image/avif',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2'
}

const startFixtureServer = async (ciphertext, plaintext, options = {}) => {
  const requests = []
  let gateSecondRange = Boolean(options.gateSecondRange)
  let attachedRequests = 0
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const attachmentMatch = /^\/api\/v1\/attachments\/([^/]+)$/.exec(url.pathname)
      if (attachmentMatch && req.method === 'GET') {
        const id = decodeURIComponent(attachmentMatch[1])
        const rangeHeader = req.headers.range ?? ''
        requests.push({
          id,
          range: rangeHeader,
          authorization: req.headers.authorization ?? ''
        })
        attachedRequests += 1
        if (gateSecondRange && attachedRequests >= 2) {
          gateSecondRange = false
          if (options.secondRangeGate) await options.secondRangeGate
        }
        if (options.delayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs))
        }
        if (id !== 'serv-stream-1') {
          res.writeHead(404).end('not found')
          return
        }
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader)
        if (!match) {
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': String(ciphertext.byteLength)
          }).end(Buffer.from(ciphertext))
          return
        }
        const start = Number(match[1])
        const end = Math.min(Number(match[2]), ciphertext.byteLength - 1)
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
      const ext = path.extname(target)
      res.writeHead(200, {
        'content-type': MIME[ext] ?? 'application/octet-stream',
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
    plaintext,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

test('video viewer streams decrypted ranges through the service worker and releases the stream on close @curation', async ({ page }) => {
  const video = await readFile(new URL('./fixtures/sample.mp4', import.meta.url))
  // Pad the valid MP4 so the prebuffer window spans several C2SP chunks while
  // the sample stays playable from its leading metadata chunk.
  const plaintext = new Uint8Array(video.byteLength + 600_000)
  plaintext.set(video)
  for (let i = video.byteLength; i < plaintext.byteLength; i += 1) plaintext[i] = (i * 13) & 0xff
  const encrypted = await encryptAttachment(plaintext, { roomId: 'general', purpose: 'message' })
  const ciphertext = encrypted.ciphertext
  let releaseSecondRange
  const secondRangeGate = new Promise((resolve) => { releaseSecondRange = resolve })
  const fixture = await startFixtureServer(ciphertext, plaintext, {
    gateSecondRange: true,
    secondRangeGate
  })
  try {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('atoll_test_token_seeded')) return
      sessionStorage.setItem('atoll_test_token_seeded', '1')
      localStorage.setItem('atoll_session_token', 'test-session-token')
    })
    const viewerUrl = `${fixture.baseUrl}/app/?rail=core.media&list=media&detail=media-viewer`
    await page.goto(viewerUrl)
    await page.waitForSelector('html[data-coralite-ready="true"]', { timeout: 15_000 })
    await page.waitForFunction(() => Boolean(document.querySelector('surface-host')?._resolvedClientContext), null, { timeout: 15_000 })

    const item = {
      id: 'att-stream-1',
      name: 'stream-sample.mp4',
      mimeType: 'video/mp4',
      size: plaintext.byteLength,
      duration: 1,
      thumbnailData: null,
      thumbnailMimeType: null,
      serverAttachmentId: 'serv-stream-1',
      inputKey: bytesToBase64Url(encrypted.inputKey),
      paddedSize: encrypted.paddedSize,
      roomId: 'general',
      messageId: 'seed-msg-stream-1',
      sender: 'You',
      createdAt: Date.now()
    }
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

    await page.evaluate(() => {
      window.__streamWaiting = []
      document.addEventListener('waiting', (event) => {
        if (event.target?.matches?.('media-viewer-panel video')) {
          window.__streamWaiting.push(Number(event.target.currentTime.toFixed(3)))
        }
      }, true)
    })
    const tile = page.locator('media-grid-view button.media-tile[data-kind="video"]')
    await expect(tile).toHaveCount(1)
    await tile.click()
    const spinner = page.locator('media-viewer-panel .media-viewer__loading')
    await expect(spinner).toBeVisible({ timeout: 5_000 })
    const spinnerAnimation = await spinner.locator('.ui-spinner__ring').evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        name: style.animationName,
        playState: el.getAnimations().map((animation) => animation.playState)
      }
    })
    expect(spinnerAnimation.name).toBe('ui-spinner-rotate')
    expect(spinnerAnimation.playState).toContain('running')
    releaseSecondRange()
    const videoEl = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    await expect(videoEl).toBeVisible({ timeout: 15_000 })
    await expect(spinner).toBeHidden()
    await expect.poll(() => videoEl.evaluate((el) => el.currentSrc)).toMatch(/\/__atoll-media\/[A-Za-z0-9_-]+$/)
    await expect.poll(() => videoEl.evaluate((el) => el.paused)).toBe(false)
    await page.waitForTimeout(150)
    // Prebuffered playback starts without a mid-play waiting stall.
    expect(await page.evaluate(() => window.__streamWaiting)).toEqual([])
    await videoEl.evaluate((el) => { el.currentTime = 0.4 })
    await expect.poll(() => videoEl.evaluate((el) => el.currentTime)).toBeGreaterThanOrEqual(0.35)
    await expect.poll(() => videoEl.evaluate((el) => el.currentSrc)).toMatch(/\/__atoll-media\/[A-Za-z0-9_-]+$/)

    const src = await videoEl.evaluate((el) => el.currentSrc)
    await expect.poll(() => fixture.requests.length).toBeGreaterThan(0)
    const authHeaders = fixture.requests.map((entry) => entry.authorization)
    expect(authHeaders.every((value) => value === 'Bearer test-session-token')).toBe(true)
    for (const entry of fixture.requests) {
      const match = /^bytes=(\d+)-(\d+)$/.exec(entry.range)
      expect(match).not.toBeNull()
      expect(Number(match[1])).toBeGreaterThanOrEqual(0)
      expect(Number(match[2])).toBeLessThan(ciphertext.byteLength)
    }
    // The video element has not fallen back to a full blob URL.
    expect(src).toContain('/__atoll-media/')

    const requested = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=100-299' } })
      const body = new Uint8Array(await response.arrayBuffer())
      return {
        status: response.status,
        contentRange: response.headers.get('content-range'),
        contentType: response.headers.get('content-type'),
        body: [...body]
      }
    }, src)
    expect(requested.status).toBe(206)
    expect(requested.contentRange).toBe(`bytes 100-299/${plaintext.byteLength}`)
    expect(requested.contentType).toBe('video/mp4')
    expect(requested.body).toEqual([...plaintext.slice(100, 300)])

    await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
    await expect(page.locator('media-viewer-panel .media-viewer')).toBeHidden()
    const statusAfterClose = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=0-9' } })
      return response.status
    }, src)
    expect(statusAfterClose).toBe(404)
    // Reopening the same attachment reuses the memory-only retained stream
    // cache: new stream URL, no re-download, and the old URL stays gone.
    const requestsBeforeReplay = fixture.requests.length
    await tile.click()
    const replayVideo = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    await expect(replayVideo).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => replayVideo.evaluate((el) => el.currentSrc)).toMatch(/\/__atoll-media\/[A-Za-z0-9_-]+$/)
    const replaySrc = await replayVideo.evaluate((el) => el.currentSrc)
    expect(replaySrc).not.toBe(src)
    await expect.poll(() => replayVideo.evaluate((el) => el.paused)).toBe(false)
    expect(fixture.requests.length).toBe(requestsBeforeReplay)
    await page.locator('curation-media-viewer [data-action="close-viewer"]').click()
    await expect(page.locator('media-viewer-panel .media-viewer')).toBeHidden()
    expect(await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=0-9' } })
      return response.status
    }, replaySrc)).toBe(404)
    const cachedPlaintextEntries = await page.evaluate(async () => {
      if (!globalThis.caches) return 0
      let matches = 0
      for (const name of await caches.keys()) {
        const cache = await caches.open(name)
        for (const request of await cache.keys()) {
          if (request.url.includes('/__atoll-media/')) matches += 1
          const response = await cache.match(request)
          const type = response?.headers?.get?.('content-type') ?? ''
          if (type.startsWith('video/')) matches += 1
        }
      }
      return matches
    })
    expect(cachedPlaintextEntries).toBe(0)
  } finally {
    await fixture.close()
  }
})


test('slow streaming prebuffer falls back to full-memory blob playback @curation', async ({ page }) => {
  const video = await readFile(new URL('./fixtures/sample.mp4', import.meta.url))
  const plaintext = new Uint8Array(video.byteLength + 5_000_000)
  plaintext.set(video)
  for (let i = video.byteLength; i < plaintext.byteLength; i += 1) plaintext[i] = (i * 17) & 0xff
  const encrypted = await encryptAttachment(plaintext, { roomId: 'general', purpose: 'message' })
  const ciphertext = encrypted.ciphertext
  const fixture = await startFixtureServer(ciphertext, plaintext, { delayMs: 1500 })
  try {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('atoll_test_token_seeded')) return
      sessionStorage.setItem('atoll_test_token_seeded', '1')
      localStorage.setItem('atoll_session_token', 'test-session-token')
    })
    const viewerUrl = `${fixture.baseUrl}/app/?rail=core.media&list=media&detail=media-viewer`
    await page.goto(viewerUrl)
    await page.waitForSelector('html[data-coralite-ready="true"]', { timeout: 15_000 })
    await page.waitForFunction(() => Boolean(document.querySelector('surface-host')?._resolvedClientContext), null, { timeout: 15_000 })
    const item = {
      id: 'att-stream-slow',
      name: 'stream-slow.mp4',
      mimeType: 'video/mp4',
      size: plaintext.byteLength,
      duration: 1,
      thumbnailData: null,
      thumbnailMimeType: null,
      serverAttachmentId: 'serv-stream-1',
      inputKey: bytesToBase64Url(encrypted.inputKey),
      paddedSize: encrypted.paddedSize,
      roomId: 'general',
      messageId: 'seed-msg-stream-slow',
      sender: 'You',
      createdAt: Date.now()
    }
    await page.evaluate(async (entry) => {
      const ctx = document.querySelector('surface-host')._resolvedClientContext
      const userId = ctx.auth.session()?.user_id ?? '__anon__'
      const sqlite = await ctx.storage.openSqlite(userId)
      const curation = await ctx.storage.openCuration(userId)
      const now = Date.now()
      await sqlite.repos.rooms.upsert({ room_id: 'general', name: 'general', created_at: now, updated_at: now })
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
    const tile = page.locator('media-grid-view button.media-tile[data-kind="video"]')
    await tile.click()
    const spinner = page.locator('media-viewer-panel .media-viewer__loading')
    await expect(spinner).toBeVisible({ timeout: 5_000 })
    const videoEl = page.locator('media-viewer-panel video.media-viewer__preview:not([hidden])')
    await expect(videoEl).toBeVisible({ timeout: 20_000 })
    await expect(spinner).toBeHidden()
    await expect.poll(() => videoEl.evaluate((el) => el.currentSrc)).toMatch(/^blob:/)
    await expect.poll(() => videoEl.evaluate((el) => el.paused)).toBe(false)
    await expect(page.locator('media-viewer-panel .media-viewer__error')).toBeHidden()
  } finally {
    await fixture.close()
  }
})
