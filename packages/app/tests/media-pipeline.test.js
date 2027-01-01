import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PRESETS, fileNameForMime, guessMimeType, mimeCategory, resolvePreset } from '../src/lib/media/presets.js'
import { probe } from '../src/lib/media/probe.js'
import { createWorkerPool } from '../src/lib/media/worker-pool.js'
import { fitWithin, transcodeImage } from '../src/lib/media/transcode/image.js'
import { transcodeVideo, transcodeVideoWithMediabunny } from '../src/lib/media/transcode/video.js'
import { transcodeAudio } from '../src/lib/media/transcode/audio.js'
import { buildFfmpegArgs, transcodeWithFfmpeg } from '../src/lib/media/transcode/fallback.js'
import { generateThumbnail } from '../src/lib/media/thumbnail.js'
import { extractPoster } from '../src/lib/media/poster.js'
import { stripAudioTags, stripMetadata } from '../src/lib/media/strip-metadata.js'
import { processAttachment, processAttachments } from '../src/lib/media/pipeline.js'
import {
  attachmentDisplay,
  attachmentKind,
  documentCategory,
  formatBytes,
  formatDuration,
  sanitizeFilename
} from '../src/lib/media/attachment-display.js'

const fakeBitmap = (width, height) => ({
  width,
  height,
  closed: false,
  close() { this.closed = true }
})

const installCanvas = (supported = ['image/webp', 'image/jpeg']) => {
  const previous = globalThis.OffscreenCanvas
  const canvases = []
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width
      this.height = height
      this.draws = []
      this.fillRects = []
      canvases.push(this)
    }

    getContext() {
      return {
        fillStyle: '',
        drawImage: (...args) => this.draws.push(args),
        fillRect: (...args) => this.fillRects.push(args)
      }
    }

    async convertToBlob({ type, quality }) {
      if (!supported.includes(type)) return new Blob(['png'], { type: 'image/png' })
      return new Blob([`${type}:${quality}`], { type })
    }
  }
  return {
    canvases,
    restore() {
      if (previous === undefined) delete globalThis.OffscreenCanvas
      else globalThis.OffscreenCanvas = previous
    }
  }
}

const taggedMp3 = () => {
  const id3 = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 10])
  const tagBody = new Uint8Array(10).fill(0xaa)
  const payload = Uint8Array.from([1, 2, 3, 4])
  const v1 = new Uint8Array(128)
  v1.set([0x54, 0x41, 0x47])
  const parts = [id3, tagBody, payload, v1]
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return { bytes, payload }
}

test('presets resolve by name with a balanced default', () => {
  assert.equal(resolvePreset('small'), PRESETS.small)
  assert.equal(resolvePreset('unknown'), PRESETS.balanced)
  assert.equal(resolvePreset(undefined), PRESETS.balanced)
  assert.equal(resolvePreset(PRESETS.high), PRESETS.high)
})

test('mime helpers classify and guess types', () => {
  assert.equal(mimeCategory('image/png'), 'image')
  assert.equal(mimeCategory('video/webm'), 'video')
  assert.equal(mimeCategory('audio/ogg'), 'audio')
  assert.equal(mimeCategory('application/pdf'), 'file')
  assert.equal(mimeCategory(''), 'file')
  assert.equal(guessMimeType('photo.JPG'), 'image/jpeg')
  assert.equal(guessMimeType('archive.zip'), 'application/octet-stream')
  assert.equal(fileNameForMime('photo.png', 'image/webp'), 'photo.webp')
  assert.equal(fileNameForMime('notes.txt', 'text/plain'), 'notes.txt')
  assert.equal(fileNameForMime('noext', 'image/avif'), 'noext.avif')
  assert.equal(fileNameForMime('', 'application/pdf'), 'attachment.pdf')
})

test('fitWithin scales down but never up', () => {
  assert.deepEqual(fitWithin(4000, 1000, 1280), { width: 1280, height: 320 })
  assert.deepEqual(fitWithin(100, 50, 1280), { width: 100, height: 50 })
  assert.deepEqual(fitWithin(0, 0, 128), { width: 1, height: 1 })
})

test('probe classifies files and reads image dimensions', async () => {
  const file = await probe(new Blob(['hello'], { type: '' }))
  assert.equal(file.category, 'file')
  assert.equal(file.size, 5)

  const bitmap = fakeBitmap(20, 10)
  const image = await probe(new Blob(['i'], { type: 'image/png' }), { createBitmap: async () => bitmap })
  assert.deepEqual({ category: image.category, width: image.width, height: image.height }, { category: 'image', width: 20, height: 10 })
  assert.equal(bitmap.closed, true)

  const broken = await probe(new Blob(['i'], { type: 'image/png' }), { createBitmap: async () => { throw new Error('bad') } })
  assert.equal(broken.category, 'image')
  assert.equal(broken.width, undefined)
})

test('probe reads media element metadata', async () => {
  const documentRef = {
    createElement: () => ({
      preload: '',
      duration: 12.5,
      videoWidth: 640,
      videoHeight: 360,
      set src(_) { queueMicrotask(() => this.onloadedmetadata?.()) },
      removeAttribute() {},
      load() {}
    })
  }
  const meta = await probe(new Blob(['v'], { type: 'video/webm' }), { documentRef })
  assert.equal(meta.category, 'video')
  assert.equal(meta.width, 640)
  assert.equal(meta.height, 360)
  assert.equal(meta.duration, 12.5)
})

test('worker pool caps concurrency and keeps results ordered', async () => {
  const pool = createWorkerPool(2)
  let active = 0
  let peak = 0
  const task = (id, ms) => pool.run(async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, ms))
    active -= 1
    return id
  })
  const results = await Promise.all([task(1, 20), task(2, 5), task(3, 5)])
  assert.deepEqual(results, [1, 2, 3])
  assert.equal(peak, 2)
})

test('worker pool keeps running after a rejection', async () => {
  const pool = createWorkerPool(1)
  await assert.rejects(pool.run(async () => { throw new Error('boom') }), /boom/)
  assert.equal(await pool.run(async () => 'ok'), 'ok')
})

test('image transcode fits the preset and falls back to webp', async () => {
  const canvas = installCanvas(['image/webp', 'image/jpeg'])
  try {
    const bitmap = fakeBitmap(4000, 1000)
    const out = await transcodeImage(new Blob(['x'], { type: 'image/png' }), 'small', {
      createBitmap: async () => bitmap
    })
    assert.equal(out.mimeType, 'image/webp')
    assert.deepEqual({ width: out.width, height: out.height }, { width: 1280, height: 320 })
    assert.equal(bitmap.closed, true)
  } finally {
    canvas.restore()
  }
})

test('image transcode prefers avif when the browser can encode it', async () => {
  const canvas = installCanvas(['image/avif', 'image/webp'])
  try {
    const out = await transcodeImage(new Blob(['x'], { type: 'image/png' }), 'balanced', {
      createBitmap: async () => fakeBitmap(3000, 2000)
    })
    assert.equal(out.mimeType, 'image/avif')
    assert.deepEqual({ width: out.width, height: out.height }, { width: 1920, height: 1280 })
  } finally {
    canvas.restore()
  }
})

test('image transcode honours an aborted signal', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    transcodeImage(new Blob(['x'], { type: 'image/png' }), 'balanced', {
      signal: controller.signal,
      createBitmap: async () => fakeBitmap(1, 1)
    }),
    { name: 'AbortError' }
  )
})

test('thumbnail is a 128x128 cover-fit crop', async () => {
  const canvas = installCanvas(['image/webp'])
  try {
    const bitmap = fakeBitmap(256, 128)
    const blob = await generateThumbnail(new Blob(['x'], { type: 'image/png' }), {
      createBitmap: async () => bitmap
    })
    assert.equal(blob.type, 'image/webp')
    assert.deepEqual(canvas.canvases[0].draws[0].slice(1), [-64, 0, 256, 128])
  } finally {
    canvas.restore()
  }
})

test('poster extraction returns null without a document', async () => {
  assert.equal(await extractPoster(new Blob(['v'], { type: 'video/webm' })), null)
})

test('poster extraction detaches the source before revoking the URL', async () => {
  const calls = []
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => { calls.push('create'); return 'blob:fake' }
  URL.revokeObjectURL = () => { calls.push('revoke') }
  const video = {
    videoWidth: 0,
    videoHeight: 0,
    duration: 0,
    set src (value) {
      calls.push(`src:${value}`)
      setTimeout(() => { video.onloadedmetadata?.() }, 0)
    },
    removeAttribute: () => { calls.push('remove-src') },
    load: () => { calls.push('load') }
  }
  try {
    // Zero duration returns null, but the cleanup order is what matters:
    // revoking while a load is in flight makes Firefox log a NetworkError.
    assert.equal(await extractPoster(new Blob(['v'], { type: 'video/webm' }), 0, {
      documentRef: { createElement: () => video }
    }), null)
    assert.deepEqual(calls, ['create', 'src:blob:fake', 'remove-src', 'load', 'revoke'])
  } finally {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
  }
})

test('video transcode uses the injected transcoder and preset', async () => {
  let target = null
  const out = await transcodeVideo(new Blob(['v'], { type: 'video/webm' }), 'small', {
    transcode: async (_file, presetTarget) => {
      target = presetTarget
      return { blob: new Blob(['out']), mimeType: 'video/webm' }
    }
  })
  assert.equal(out.mimeType, 'video/webm')
  assert.equal(target.maxWidth, 854)
  assert.equal(target.videoBitrate, 1_000_000)
})

test('video transcode reports unsupported without a transcoder', async () => {
  await assert.rejects(
    transcodeVideo(new Blob(['v'], { type: 'video/webm' }), 'balanced'),
    { name: 'UnsupportedMediaError' }
  )
})

test('audio transcode uses the injected transcoder and preset', async () => {
  let target = null
  const out = await transcodeAudio(new Blob(['a'], { type: 'audio/ogg' }), 'high', {
    transcode: async (_file, presetTarget) => {
      target = presetTarget
      return { blob: new Blob(['out']), mimeType: 'audio/webm' }
    }
  })
  assert.equal(out.mimeType, 'audio/webm')
  assert.equal(target.bitrate, 96_000)
})

test('ffmpeg fallback builds bounded scale args', () => {
  const args = buildFfmpegArgs({ maxWidth: 1280, maxHeight: 720, videoBitrate: 2_000_000, audioBitrate: 64_000 })
  assert.equal(args[0], '-vf')
  assert.match(args[1], /1280/)
  assert.match(args[1], /720/)
  assert.ok(args.includes('2000000'))
  assert.ok(args.includes('64000'))
})

test('ffmpeg fallback requires the lazily loaded instance', async () => {
  await assert.rejects(transcodeWithFfmpeg(new Blob(['x']), {}), /not loaded/)
})

test('ffmpeg fallback writes, runs and reads through the injected instance', async () => {
  const files = new Map()
  const ffmpeg = {
    args: null,
    FS: (operation, name, data) => {
      if (operation === 'writeFile') files.set(name, data)
      else if (operation === 'readFile') return files.get(name)
      else files.delete(name)
    },
    run: async (...args) => {
      ffmpeg.args = args
      files.set('output.webm', Uint8Array.from([9, 8, 7]))
    }
  }
  const out = await transcodeWithFfmpeg(new Blob(['in'], { type: 'video/webm' }), { maxWidth: 640, maxHeight: 360 }, { ffmpeg })
  assert.equal(out.mimeType, 'video/webm')
  assert.ok(ffmpeg.args.includes('input.webm'))
  assert.ok(ffmpeg.args.includes('output.webm'))
  assert.equal(files.size, 0)
})

test('audio tags are stripped without touching the payload', () => {
  const { bytes, payload } = taggedMp3()
  const stripped = stripAudioTags(bytes)
  assert.deepEqual([...stripped], [...payload])
  assert.equal(stripAudioTags(payload), payload)
})

test('stripMetadata removes audio tags and leaves documents alone', async () => {
  const { bytes, payload } = taggedMp3()
  const stripped = await stripMetadata(new Blob([bytes], { type: 'audio/mpeg' }))
  assert.deepEqual([...new Uint8Array(await stripped.arrayBuffer())], [...payload])

  const document = new Blob(['%PDF'], { type: 'application/pdf' })
  assert.equal(await stripMetadata(document), document)
})

test('the pipeline keeps metadata when stripping is disabled', async () => {
  const { bytes } = taggedMp3()
  const file = new Blob([bytes], { type: 'audio/mpeg' })
  const kept = await processAttachment(file, { stripMetadata: false })
  assert.deepEqual([...new Uint8Array(await kept.blob.arrayBuffer())], [...bytes])

  const stripped = await processAttachment(file, { stripMetadata: true })
  assert.notDeepEqual([...new Uint8Array(await stripped.blob.arrayBuffer())], [...bytes])
})

test('documents pass through the pipeline untouched', async () => {
  const file = new Blob(['%PDF'], { type: 'application/pdf' })
  const events = []
  const result = await processAttachment(file, { onProgress: (event) => events.push(event) })
  assert.equal(result.category, 'file')
  assert.equal(result.quality, 'original')
  assert.equal(result.blob, file)
  assert.equal(result.thumbnail, null)
  assert.deepEqual(events.at(-1), { percent: 100, stage: 'done' })
})

test('image processing degrades to passthrough when encoders are unavailable', async () => {
  const file = new Blob(['not-an-image'], { type: 'image/png' })
  const result = await processAttachment(file)
  assert.equal(result.category, 'image')
  assert.equal(result.quality, 'passthrough')
  assert.equal(result.thumbnail, null)
  assert.equal(result.blob, file)
})

test('processing honours an aborted signal', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    processAttachment(new Blob(['x'], { type: 'text/plain' }), { signal: controller.signal }),
    { name: 'AbortError' }
  )
})

test('attachment display helpers classify documents', () => {
  assert.equal(attachmentKind('image/png'), 'image')
  assert.equal(attachmentKind('video/webm'), 'video')
  assert.equal(attachmentKind('audio/ogg'), 'audio')
  assert.equal(attachmentKind('application/pdf'), 'document')
  assert.deepEqual(documentCategory('report.pdf', 'application/pdf'), { tone: 'document', icon: 'document-text' })
  assert.deepEqual(documentCategory('data.csv', ''), { tone: 'sheet', icon: 'document-text' })
  assert.deepEqual(documentCategory('deck.key', ''), { tone: 'presentation', icon: 'clapperboard-play' })
  assert.deepEqual(documentCategory('main.rs', 'text/plain'), { tone: 'code', icon: 'document-text' })
  assert.deepEqual(documentCategory('bundle.zip', ''), { tone: 'archive', icon: 'paperclip' })
  assert.deepEqual(documentCategory('mockup.fig', ''), { tone: 'design', icon: 'palette' })
  assert.deepEqual(documentCategory('song.mp3', ''), { tone: 'audio', icon: 'music-note' })
  assert.deepEqual(documentCategory('mystery.bin', ''), { tone: 'generic', icon: 'paperclip' })
  assert.deepEqual(attachmentDisplay('pixel.webp', 'image/webp'), { tone: 'image', icon: 'gallery' })
})

test('attachment display helpers format names, sizes and durations', () => {
  assert.equal(sanitizeFilename('a/b\\c:d?.txt'), 'a-b-c-d-.txt')
  assert.equal(sanitizeFilename(''), 'Attachment')
  assert.equal(sanitizeFilename('x'.repeat(200)).length, 100)
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(999), '999 B')
  assert.equal(formatBytes(65536), '64 KB')
  assert.equal(formatBytes(1_500_000), '1.4 MB')
  assert.equal(formatDuration(0), '0:00')
  assert.equal(formatDuration(75), '1:15')
})

test('processAttachments preserves input order', async () => {
  const first = new Blob(['a'], { type: 'text/plain' })
  const second = new Blob(['b'], { type: 'application/pdf' })
  const results = await processAttachments([first, second])
  assert.deepEqual(results.map((result) => result.category), ['file', 'file'])
  assert.equal(results[0].blob, first)
  assert.equal(results[1].blob, second)
})


const fakeMediabunny = (calls, options = {}) => {
  const sourceVideoCodec = options.videoCodec ?? 'avc'
  const sourceAudioCodec = options.audioCodec ?? 'aac'
  const sourceMime = options.mimeType ?? (
    sourceVideoCodec === 'vp9' || sourceVideoCodec === 'vp8' || sourceAudioCodec === 'opus'
      ? 'video/webm'
      : 'video/mp4'
  )
  class FakeInput {
    constructor (config) {
      this.config = config
    }
    async getPrimaryVideoTrack () {
      return {
        type: 'video',
        getDisplayWidth: async () => options.width ?? 640,
        getDisplayHeight: async () => options.height ?? 360,
        getCodec: async () => sourceVideoCodec,
        canDecode: async () => options.videoCanDecode ?? true
      }
    }
    async getPrimaryAudioTrack () {
      if (options.noAudio) return null
      return {
        type: 'audio',
        getCodec: async () => sourceAudioCodec,
        canDecode: async () => options.audioCanDecode ?? true,
        getNumberOfChannels: async () => options.audioChannels ?? 2,
        getSampleRate: async () => options.audioSampleRate ?? 48000
      }
    }
    async getMimeType () {
      return sourceMime
    }
    async getFormat () {
      return { mimeType: sourceMime.split(';')[0].trim() }
    }
    async dispose () {}
  }
  class FakeOutput {
    constructor (config) {
      this.target = config.target
      this.format = config.format
    }
  }
  class FakeBufferTarget {}
  class FakeMp4OutputFormat {
    constructor (config) {
      this.mimeType = 'video/mp4'
      this.config = config
    }
  }
  class FakeWebMOutputFormat {
    constructor (config) {
      this.mimeType = 'video/webm'
      this.config = config
    }
  }
  class FakeBlobSource {}
  const Conversion = {
    async init (config) {
      calls.push(config)
      const runIndex = calls.length
      const formatMime = config.output.format?.mimeType ?? 'video/mp4'
      const targetAudio = config.audio?.discard ? null : (config.audio?.codec ?? sourceAudioCodec)
      const targetVideo = config.video?.codec ?? sourceVideoCodec
      const discarded = []
      if (options.discardAudioForFormat === formatMime || options.discardAudioForCodec === targetAudio) {
        discarded.push({ track: { type: 'audio' }, reason: 'no_encodable_target_codec' })
      }
      if (options.discardVideoForFormat === formatMime || options.discardVideoForCodec === targetVideo) {
        discarded.push({ track: { type: 'video' }, reason: 'no_encodable_target_codec' })
      }
      return {
        isValid: options.invalidForFormat === formatMime ? false : true,
        discardedTracks: discarded,
        onProgress: null,
        async execute () {
          if (options.failConversionForFormat === formatMime) {
            throw new Error('conversion failed')
          }
          if (options.failAudio && runIndex === 1 && !config.audio?.discard) {
            throw new Error('audio codec unsupported')
          }
          config.output.target.buffer = new Uint8Array([1, 2, 3, 4]).buffer
        },
        async cancel () {}
      }
    }
  }
  const canEncodeVideo = async (codec, encodeOptions) => {
    options.videoProbes?.push({ codec, ...encodeOptions })
    const allowed = options.encodableVideo ?? ['avc', 'vp9', 'vp8']
    return allowed.includes(codec)
  }
  const canEncodeAudio = async (codec, encodeOptions) => {
    options.audioProbes?.push({ codec, ...encodeOptions })
    const allowed = options.encodableAudio ?? ['aac', 'opus']
    return allowed.includes(codec)
  }
  return {
    Input: FakeInput,
    Output: FakeOutput,
    Conversion,
    ALL_FORMATS: {},
    BlobSource: FakeBlobSource,
    Mp4OutputFormat: FakeMp4OutputFormat,
    WebMOutputFormat: FakeWebMOutputFormat,
    BufferTarget: FakeBufferTarget,
    canEncodeVideo,
    canEncodeAudio
  }
}

test('Mediabunny video transcode prefers H.264/AAC MP4 and never upscales', async () => {
  const calls = []
  const upscale = await transcodeVideoWithMediabunny(
    new Blob(['video'], { type: 'video/mp4' }),
    { maxWidth: 1920, maxHeight: 1080, videoBitrate: 4_000_000, audioBitrate: 96_000 },
    { load: async () => fakeMediabunny(calls, { width: 640, height: 360 }) }
  )
  assert.equal(upscale.width, 640)
  assert.equal(upscale.height, 360)
  assert.equal(upscale.mimeType, 'video/mp4')
  assert.equal(upscale.videoCodec, 'avc')
  assert.equal(upscale.audioCodec, 'aac')
  assert.equal(upscale.retainedOriginal, false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tracks, 'primary')
  assert.equal(calls[0].output.format.mimeType, 'video/mp4')
  assert.equal(calls[0].video.codec, 'avc')
  assert.deepEqual(calls[0].tags, {})
  assert.equal(calls[0].video.width, undefined)
  assert.equal(calls[0].video.height, undefined)
  assert.equal(calls[0].video.bitrate, 4_000_000)
  assert.deepEqual(calls[0].audio, {})

  calls.length = 0
  const downscale = await transcodeVideoWithMediabunny(
    new Blob(['video'], { type: 'video/mp4' }),
    { maxWidth: 1280, maxHeight: 720, videoBitrate: 2_000_000, audioBitrate: 64_000 },
    { load: async () => fakeMediabunny(calls, { width: 1920, height: 1080 }) }
  )
  assert.equal(downscale.width, 1280)
  assert.equal(downscale.height, 720)
  assert.equal(calls[0].video.width, 1280)
  assert.equal(calls[0].video.height, 720)
})

test('Mediabunny retains a universal original when H.264 encoding is unavailable and offers WebM fallback', async () => {
  const calls = []
  const videoProbes = []
  const audioProbes = []
  const file = new Blob(['original-video'], { type: 'video/mp4' })
  const mediabunny = () => fakeMediabunny(calls, {
    width: 1920,
    height: 1080,
    encodableVideo: ['vp9', 'vp8'],
    encodableAudio: ['opus'],
    videoProbes,
    audioProbes
  })
  const primary = await transcodeVideoWithMediabunny(
    file,
    { maxWidth: 1280, maxHeight: 720, videoBitrate: 2_000_000, audioBitrate: 64_000 },
    { load: async () => mediabunny() }
  )
  assert.equal(primary.retainedOriginal, true)
  assert.equal(primary.fallbackAvailable, true)
  assert.equal(primary.mimeType, 'video/mp4')
  assert.equal(primary.videoCodec, 'avc')
  assert.equal(primary.audioCodec, 'aac')
  assert.equal(primary.blob, file)
  assert.equal(calls.length, 0)
  assert.equal(videoProbes[0].codec, 'avc')
  assert.equal(audioProbes[0].codec, 'opus')
  assert.equal(audioProbes[0].numberOfChannels, 2)
  assert.equal(audioProbes[0].sampleRate, 48000)
  assert.equal(audioProbes[0].bitrate, 64_000)

  calls.length = 0
  const variant = await transcodeVideoWithMediabunny(
    file,
    { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
    { load: async () => mediabunny(), allowRetainedOriginal: false }
  )
  assert.equal(variant.retainedOriginal, false)
  assert.equal(variant.mimeType, 'video/webm')
  assert.equal(variant.videoCodec, 'vp9')
  assert.equal(variant.audioCodec, 'opus')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].output.format.mimeType, 'video/webm')
  assert.equal(calls[0].video.codec, 'vp9')
  assert.deepEqual(calls[0].audio, { codec: 'opus', bitrate: 48_000 })
})

test('Mediabunny falls back from VP9 to VP8 and never drops audio', async () => {
  const calls = []
  const out = await transcodeVideoWithMediabunny(
    new Blob(['video'], { type: 'video/webm' }),
    { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
    {
      allowRetainedOriginal: false,
      load: async () => fakeMediabunny(calls, {
        width: 1920,
        height: 1080,
        mimeType: 'video/webm',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        encodableVideo: ['vp8']
      })
    }
  )
  assert.equal(out.mimeType, 'video/webm')
  assert.equal(out.videoCodec, 'vp8')
  assert.equal(out.audioCodec, 'opus')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].video.codec, 'vp8')
  assert.deepEqual(calls[0].audio, {})
})

test('Mediabunny chooses another profile to preserve audio when the universal audio encoder is unavailable', async () => {
  const calls = []
  const out = await transcodeVideoWithMediabunny(
    new Blob(['video'], { type: 'video/webm' }),
    { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
    {
      allowRetainedOriginal: false,
      load: async () => fakeMediabunny(calls, {
        width: 1280,
        height: 720,
        mimeType: 'video/webm',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        encodableVideo: ['avc', 'vp9'],
        encodableAudio: ['opus']
      })
    }
  )
  assert.equal(out.mimeType, 'video/webm')
  assert.equal(out.videoCodec, 'vp9')
  assert.equal(out.audioCodec, 'opus')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].video.codec, 'vp9')
  assert.deepEqual(calls[0].audio, {})
})

test('Mediabunny keeps the original instead of producing a video-only rendition when audio cannot be preserved', async () => {
  const calls = []
  const file = new Blob(['original'], { type: 'video/mp4' })
  const out = await transcodeVideoWithMediabunny(
    file,
    { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
    {
      load: async () => fakeMediabunny(calls, {
        width: 1280,
        height: 720,
        encodableVideo: ['vp9', 'vp8'],
        encodableAudio: []
      })
    }
  )
  assert.equal(out.retainedOriginal, true)
  assert.equal(out.fallbackAvailable, false)
  assert.equal(out.blob, file)
  assert.equal(calls.length, 0)
})

test('Mediabunny rejects profiles whose conversion discards primary tracks', async () => {
  const calls = []
  const out = await transcodeVideoWithMediabunny(
    new Blob(['video'], { type: 'video/mp4' }),
    { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
    {
      allowRetainedOriginal: false,
      load: async () => fakeMediabunny(calls, {
        width: 1280,
        height: 720,
        encodableVideo: ['avc', 'vp9'],
        discardAudioForFormat: 'video/mp4'
      })
    }
  )
  assert.equal(out.mimeType, 'video/webm')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].video.codec, 'avc')
  assert.equal(calls[1].video.codec, 'vp9')
})

test('Mediabunny keeps the original when the source video cannot be decoded', async () => {
  const calls = []
  const file = new Blob(['original'], { type: 'video/mp4' })
  const out = await transcodeVideoWithMediabunny(
    file,
    { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
    { load: async () => fakeMediabunny(calls, { width: 1280, height: 720, videoCanDecode: false }) }
  )
  assert.equal(out.retainedOriginal, true)
  assert.equal(out.fallbackAvailable, false)
  assert.equal(out.blob, file)
  assert.equal(calls.length, 0)
})

test('Mediabunny rejects non-universal sources when no profile preserves them', async () => {
  const calls = []
  await assert.rejects(
    transcodeVideoWithMediabunny(
      new Blob(['video'], { type: 'video/webm' }),
      { maxWidth: 854, maxHeight: 480, videoBitrate: 1_000_000, audioBitrate: 48_000 },
      {
        allowRetainedOriginal: false,
        load: async () => fakeMediabunny(calls, {
          width: 1280,
          height: 720,
          mimeType: 'video/webm',
          videoCodec: 'vp9',
          audioCodec: 'opus',
          encodableVideo: [],
          encodableAudio: []
        })
      }
    ),
    { name: 'UnsupportedMediaError' }
  )
})
