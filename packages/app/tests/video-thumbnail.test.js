import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { extractMetadataThumbnail, extractMetadataThumbnails } from '../src/lib/media/metadata-thumbnail.js'
import { processAttachment } from '../src/lib/media/pipeline.js'
import { generateThumbnail } from '../src/lib/media/thumbnail.js'
import { blobToDataUrl, dataUrlToBlob } from '../src/lib/media/data-url.js'
import {
  cacheAttachmentThumbnail,
  cachedAttachmentThumbnail,
  cachedAttachmentThumbnailUrl,
  removeAttachmentThumbnail,
  thumbnailCacheKey
} from '../src/lib/attachment-thumbnail-cache.js'

const fixture = (name) => new Blob([readFileSync(new URL(`fixtures/${name}`, import.meta.url))])

test('Mediabunny extracts embedded cover art from MP4 and MKV', async () => {
  for (const name of ['sample-cover.mp4', 'sample-cover.mkv']) {
    const candidates = await extractMetadataThumbnails(fixture(name))
    assert.ok(candidates.length >= 1, `${name} should expose cover art`)
    assert.equal(candidates[0].mimeType, 'image/jpeg')
    assert.equal(candidates[0].kind, 'coverFront')
    const bytes = new Uint8Array(await candidates[0].blob.arrayBuffer())
    assert.equal(bytes[0], 0xff)
    assert.equal(bytes[1], 0xd8)
  }
  assert.equal(await extractMetadataThumbnail(fixture('sample-cover.mp4')).then(Boolean), true)
})

test('videos without embedded cover art and non-media files return no metadata candidates', async () => {
  assert.deepEqual(await extractMetadataThumbnails(fixture('sample.mp4')), [])
  assert.deepEqual(await extractMetadataThumbnails(new Blob(['not media'])), [])
  assert.equal(await extractMetadataThumbnail(new Blob(['not media'])), null)
})

test('metadata candidates prefer coverFront and skip invalid or oversized images', async () => {
  const first = new Uint8Array([1, 2, 3])
  const second = new Uint8Array([4, 5])
  const oversized = new Uint8Array(32)
  const fakeLoader = async () => ({
    Input: class {
      constructor() {}
      async getMetadataTags() {
        return {
          images: [
            { data: first, mimeType: 'image/jpg', kind: 'coverBack' },
            { data: oversized, mimeType: 'image/png', kind: 'coverFront' },
            { data: second, mimeType: 'image/png', kind: 'coverFront' }
          ],
          raw: {
            other: { data: second, mimeType: 'image/png' },
            font: { data: new Uint8Array([0]), mimeType: 'font/ttf' }
          }
        }
      }

      dispose() {}
    },
    BlobSource: class {},
    MP4: {},
    QTFF: {},
    WEBM: {},
    MATROSKA: {}
  })
  const candidates = await extractMetadataThumbnails(new Blob(['video']), {
    load: fakeLoader,
    maxBytes: 8
  })
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].kind, 'coverFront')
  assert.equal(candidates[0].mimeType, 'image/png')
  assert.deepEqual([...new Uint8Array(await candidates[0].blob.arrayBuffer())], [...second])
  assert.equal(candidates[1].kind, 'coverBack')
  assert.equal(candidates[1].mimeType, 'image/jpeg')
  assert.ok(candidates.every((candidate) => candidate.blob.size <= 8))
})

test('metadata extraction rejects aborts and loader failures', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    extractMetadataThumbnails(fixture('sample-cover.mp4'), { signal: controller.signal }),
    { name: 'AbortError' }
  )
  assert.deepEqual(await extractMetadataThumbnails(new Blob(['video']), {
    load: async () => { throw new Error('offline') }
  }), [])
})

test('thumbnail data URLs round-trip for durable SQLite persistence', async () => {
  const blob = new Blob([new Uint8Array([0xff, 0xd8, 0x01, 0x02])], { type: 'image/jpeg' })
  const dataUrl = await blobToDataUrl(blob)
  assert.match(dataUrl, /^data:image\/jpeg;base64,/)
  const restored = dataUrlToBlob(dataUrl)
  assert.equal(restored.type, 'image/jpeg')
  assert.deepEqual([...new Uint8Array(await restored.arrayBuffer())], [0xff, 0xd8, 0x01, 0x02])
  assert.equal(dataUrlToBlob('not a data url'), null)
})

test('pipeline prefers embedded metadata thumbnails before generating a poster', async () => {
  const metadataBlob = new Blob(['metadata'], { type: 'image/jpeg' })
  const posterBlob = new Blob(['poster'], { type: 'image/jpeg' })
  const calls = []
  const result = await processAttachment(new Blob(['video'], { type: 'video/mp4' }), {
    extractMetadataThumbnails: async () => [{ blob: metadataBlob, mimeType: 'image/jpeg', kind: 'coverFront' }],
    extractPoster: async () => {
      calls.push('poster')
      return posterBlob
    },
    generateThumbnail: async (source) => {
      calls.push(source === metadataBlob ? 'metadata' : 'other')
      return new Blob(['thumb'], { type: 'image/jpeg' })
    }
  })
  assert.deepEqual(calls, ['metadata'])
  assert.equal(result.thumbnailSource, 'metadata')
  assert.equal(result.thumbnailMimeType, 'image/jpeg')
  assert.equal(result.thumbnail.type, 'image/jpeg')
})

test('pipeline falls back to poster frames and never decodes the video blob as an image', async () => {
  const posterBlob = new Blob(['poster'], { type: 'image/jpeg' })
  const attempts = []
  const thumbSources = []
  const result = await processAttachment(new Blob(['video'], { type: 'video/mp4' }), {
    extractMetadataThumbnails: async () => [],
    extractPoster: async (_blob, atTimeMs) => {
      attempts.push(atTimeMs)
      return atTimeMs === 0 ? posterBlob : null
    },
    generateThumbnail: async (source) => {
      thumbSources.push(source)
      return new Blob(['thumb'], { type: 'image/webp' })
    }
  })
  assert.deepEqual(attempts, [1000, 0])
  assert.deepEqual(thumbSources, [posterBlob])
  assert.equal(result.poster, posterBlob)
  assert.equal(result.thumbnailSource, 'poster')
  assert.equal(result.thumbnailMimeType, 'image/webp')
})

test('pipeline leaves the thumbnail empty when metadata and poster generation both fail', async () => {
  let decoderCalls = 0
  const result = await processAttachment(new Blob(['video'], { type: 'video/mp4' }), {
    extractMetadataThumbnails: async () => [],
    extractPoster: async () => null,
    generateThumbnail: async () => {
      decoderCalls += 1
      return new Blob(['unexpected'], { type: 'image/webp' })
    }
  })
  assert.equal(result.thumbnail, null)
  assert.equal(result.thumbnailSource, null)
  assert.equal(decoderCalls, 0, 'video bytes must not be passed to the image decoder')
})

test('pipeline tries the next metadata image when the first one cannot be decoded', async () => {
  const bad = new Blob(['bad'], { type: 'image/png' })
  const good = new Blob(['good'], { type: 'image/jpeg' })
  const seen = []
  const result = await processAttachment(new Blob(['video'], { type: 'video/mp4' }), {
    extractMetadataThumbnails: async () => [
      { blob: bad, mimeType: 'image/png' },
      { blob: good, mimeType: 'image/jpeg' }
    ],
    extractPoster: async () => null,
    generateThumbnail: async (source) => {
      seen.push(source)
      if (source === bad) throw new Error('decode failed')
      return new Blob(['thumb'], { type: 'image/webp' })
    }
  })
  assert.deepEqual(seen, [bad, good])
  assert.equal(result.thumbnailSource, 'metadata')
})

test('thumbnail generation falls back to an HTML image when createImageBitmap is missing', async () => {
  const previous = globalThis.OffscreenCanvas
  const canvases = []
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width
      this.height = height
      this.draws = []
      canvases.push(this)
    }

    getContext() {
      return { drawImage: (...args) => this.draws.push(args) }
    }

    async convertToBlob({ type }) {
      return new Blob(['thumb'], { type })
    }
  }
  const calls = []
  const image = {
    naturalWidth: 64,
    naturalHeight: 48,
    complete: false,
    set src(value) {
      calls.push(value)
      setTimeout(() => { this.onload?.() }, 0)
    },
    removeAttribute: () => {}
  }
  try {
    const blob = await generateThumbnail(new Blob(['image'], { type: 'image/jpeg' }), {
      createBitmap: null,
      documentRef: { createElement: (tag) => tag === 'img' ? image : null }
    })
    assert.equal(blob.type, 'image/webp')
    assert.equal(calls.length, 1)
    assert.equal(canvases[0].draws.length, 1)
  } finally {
    if (previous === undefined) delete globalThis.OffscreenCanvas
    else globalThis.OffscreenCanvas = previous
  }
})

test('thumbnail cache keys avoid clobbering full attachment bytes', () => {
  const bytes = new Uint8Array([1, 2, 3])
  try {
    const url = cacheAttachmentThumbnail('a1', bytes, 'image/webp')
    assert.equal(thumbnailCacheKey('a1'), 'a1:thumbnail')
    assert.equal(typeof url, 'string')
    assert.deepEqual([...cachedAttachmentThumbnail('a1')], [...bytes])
    assert.equal(cachedAttachmentThumbnailUrl('a1'), url)
    assert.equal(cachedAttachmentThumbnailUrl('missing'), null)
  } finally {
    removeAttachmentThumbnail('a1')
  }
  assert.equal(cachedAttachmentThumbnail('a1'), null)
})
