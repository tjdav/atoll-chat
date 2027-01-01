import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const JS_DIR = fileURLToPath(new URL('../dist/assets/js', import.meta.url))

test('video transcode negotiates a supported fallback codec when H.264 encoding is unavailable @curation', async ({ page }) => {
  const chunk = (await readdir(JS_DIR)).find((name) => /^video-[A-Z0-9]+\.js$/.test(name))
  expect(chunk).toBeTruthy()
  const sample = (await readFile(new URL('./fixtures/sample.mp4', import.meta.url))).toString('base64')
  await page.addInitScript(() => {
    const original = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = async (config) => {
      if (String(config?.codec || '').toLowerCase().startsWith('avc')) {
        return { supported: false, config }
      }
      return original(config)
    }
  })
  await page.goto('/index.html')
  const run = (allowRetainedOriginal) => page.evaluate(async ({ base64, chunk, allowRetainedOriginal }) => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const mod = await import(`/assets/js/${chunk}`)
    try {
      const out = await mod.transcodeVideo(
        new Blob([bytes], { type: 'video/mp4' }),
        'small',
        { allowRetainedOriginal }
      )
      return {
        ok: true,
        mimeType: out.mimeType,
        videoCodec: out.videoCodec,
        audioCodec: out.audioCodec,
        retainedOriginal: out.retainedOriginal,
        fallbackAvailable: out.fallbackAvailable,
        blobType: out.blob.type
      }
    } catch (error) {
      return { ok: false, error: String(error?.message || error) }
    }
  }, { base64: sample, chunk, allowRetainedOriginal })

  const primary = await run(true)
  expect(primary.ok).toBe(true)
  expect(primary.retainedOriginal).toBe(true)
  expect(primary.fallbackAvailable).toBe(true)
  expect(primary.mimeType).toBe('video/mp4')
  expect(primary.videoCodec).toBe('avc')
  expect(primary.blobType).toBe('video/mp4')

  const variant = await run(false)
  expect(variant.ok).toBe(true)
  expect(variant.retainedOriginal).toBe(false)
  expect(variant.mimeType).toBe('video/webm')
  expect(['vp9', 'vp8']).toContain(variant.videoCodec)
  expect(variant.audioCodec).toBe(null)
  expect(variant.blobType).toBe('video/webm')
})
