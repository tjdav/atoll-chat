import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import transcriptionPlugin from '../src/plugins/transcription-plugin.js'
import {
  createModelCache,
  deleteModel,
  ensureModelFiles,
  getDownloadedModels,
  loadManifest
} from '../src/lib/transcription/model-loader.js'
import {
  decodeAudioToMono,
  transcribeWithEngine
} from '../src/lib/transcription/inference.js'
import { isBadTranscript } from '../src/lib/transcription/quality-check.js'
import {
  findModelForLanguage,
  manifestUrlFor,
  resolveModelForMode,
  tinyAsrModels
} from '../src/lib/transcription/models.js'

const commonFiles = [
  { name: 'silero_vad.onnx', size_bytes: 4, sha256: '0'.repeat(64) },
  { name: 'tinylid.bin', size_bytes: 4, sha256: '0'.repeat(64) },
  { name: 'tinypar.tpar', size_bytes: 2, sha256: '0'.repeat(64) }
]

const manifestFixture = (baseUrl = 'https://chat.test/models/stt/v1/') => ({
  schema_version: 1,
  stt: {
    default_model: 'tinyasr-en-es-it-pt',
    base_url: baseUrl,
    models: [
      {
        id: 'tinyasr-en-es-it-pt',
        version: 1,
        size_bytes: 14,
        files: [{ name: 'en-es-it-pt.tzf', size_bytes: 4, sha256: '0'.repeat(64) }, ...commonFiles]
      },
      {
        id: 'tinyasr-fr-de',
        version: 1,
        size_bytes: 14,
        files: [{ name: 'fr-de.tzf', size_bytes: 4, sha256: '0'.repeat(64) }, ...commonFiles]
      }
    ]
  }
})

const fileBodies = {
  'tinyasr-en-es-it-pt/1/en-es-it-pt.tzf': 'TZF1',
  'tinyasr-en-es-it-pt/1/silero_vad.onnx': 'VAD1',
  'tinyasr-en-es-it-pt/1/tinylid.bin': 'LID1',
  'tinyasr-en-es-it-pt/1/tinypar.tpar': 'PA',
  'tinyasr-fr-de/1/fr-de.tzf': 'TZF2',
  'tinyasr-fr-de/1/silero_vad.onnx': 'VAD2',
  'tinyasr-fr-de/1/tinylid.bin': 'LID2',
  'tinyasr-fr-de/1/tinypar.tpar': 'PA'
}

const fakeFetch = async (url) => {
  const href = String(url)
  if (href.endsWith('/models/manifest.json')) {
    return new Response(JSON.stringify(manifestFixture()), { status: 200 })
  }
  const match = href.match(/\/models\/stt\/v1\/(.+)$/)
  if (match) {
    const key = decodeURIComponent(match[1])
    if (key in fileBodies) return new Response(fileBodies[key], { status: 200 })
  }
  return new Response('missing', { status: 404 })
}

test('transcription manifest URL resolves from capabilities and TinyASR packs map to languages', () => {
  assert.equal(
    manifestUrlFor({ stt_models_base_url: 'http://127.0.0.1:8080/models/stt/v1/' }),
    'http://127.0.0.1:8080/models/manifest.json'
  )
  assert.equal(manifestUrlFor(null), '/models/manifest.json')
  const manifest = manifestFixture()
  const models = tinyAsrModels(manifest)
  assert.deepEqual(models.map((model) => model.id), ['tinyasr-en-es-it-pt', 'tinyasr-fr-de'])
  assert.equal(resolveModelForMode(manifest, 'fast').model.id, 'tinyasr-en-es-it-pt')
  assert.equal(findModelForLanguage(models, 'fr').model.id, 'tinyasr-fr-de')
  assert.equal(findModelForLanguage(models, 'de').language, 'de')
  assert.equal(findModelForLanguage(models, 'ja'), null)
  assert.throws(() => resolveModelForMode({ stt: { models: [] } }, 'fast'), /transcription_model_unavailable/)
})

test('quality-check flags empty and implausibly short transcripts', () => {
  assert.equal(isBadTranscript('', 1000), true)
  assert.equal(isBadTranscript('   ', 1000), true)
  assert.equal(isBadTranscript('hi', 20_000), true)
  assert.equal(isBadTranscript('hello there friend', 3000), false)
})

test('model loader downloads TinyASR files with progress, lists and deletes cached models', async () => {
  const cacheStore = createModelCache({ caches: null })
  const progress = []
  const manifest = await loadManifest({
    manifestUrl: '/models/manifest.json',
    fetchFn: fakeFetch,
    cacheStore
  })
  assert.equal(manifest.stt.models.length, 2)

  const ensured = await ensureModelFiles({
    manifest,
    mode: 'fast',
    cacheStore,
    fetchFn: fakeFetch,
    onProgress: (event) => progress.push(event)
  })
  assert.equal(ensured.model.id, 'tinyasr-en-es-it-pt')
  const downloading = progress.filter((event) => event.stage === 'downloading')
  assert.ok(downloading.some((event) => event.done))
  assert.ok(downloading.some((event) => event.file === 'en-es-it-pt.tzf' && event.loadedBytes > 0))
  let previousBytes = 0
  for (const event of downloading) {
    assert.ok(event.loadedBytes >= previousBytes)
    assert.ok(event.loadedBytes <= event.totalBytes)
    previousBytes = event.loadedBytes
  }
  assert.equal(downloading.at(-1).done, true)
  assert.equal(downloading.at(-1).loadedBytes, downloading.at(-1).totalBytes)

  const cachedProgress = []
  await ensureModelFiles({
    manifest,
    mode: 'fast',
    cacheStore,
    fetchFn: fakeFetch,
    onProgress: (event) => cachedProgress.push(event)
  })
  assert.deepEqual(cachedProgress, [])

  const downloaded = await getDownloadedModels({ manifest, cacheStore })
  assert.deepEqual(downloaded.map((model) => [model.id, model.mode, model.variant]), [['tinyasr-en-es-it-pt', 'fast', null]])

  const offline = await loadManifest({
    manifestUrl: '/models/manifest.json',
    fetchFn: async () => { throw new Error('offline') },
    cacheStore
  })
  assert.equal(offline.stt.default_model, 'tinyasr-en-es-it-pt')

  assert.equal(await deleteModel('tinyasr-en-es-it-pt', { manifest, cacheStore }), true)
  assert.deepEqual(await getDownloadedModels({ manifest, cacheStore }), [])
  assert.equal(await deleteModel('missing-model', { manifest, cacheStore }), false)
})

test('audio decoding falls back to callback and offline WebKit-style contexts', async () => {
  const saved = {
    AudioContext: globalThis.AudioContext,
    webkitAudioContext: globalThis.webkitAudioContext,
    OfflineAudioContext: globalThis.OfflineAudioContext
  }
  try {
    const decodedBuffer = {
      numberOfChannels: 1,
      length: 4,
      sampleRate: 16000,
      getChannelData: () => new Float32Array([0.1, -0.1, 0.2, -0.2])
    }
    let closed = false
    class CallbackContext {
      constructor() {}
      decodeAudioData(_buffer, success) {
        setTimeout(() => success(decodedBuffer), 0)
      }
      async close() { closed = true }
    }
    globalThis.AudioContext = undefined
    globalThis.webkitAudioContext = undefined
    globalThis.OfflineAudioContext = CallbackContext
    const result = await decodeAudioToMono(new ArrayBuffer(8))
    assert.equal(result.samples.length, 4)
    assert.ok(Math.abs(result.samples[2] - 0.2) < 1e-6)
    assert.equal(result.durationMs, 0.25)
    assert.equal(closed, true)

    class PromiseContext {
      constructor() {}
      decodeAudioData() {
        return Promise.resolve({
          numberOfChannels: 2,
          length: 2,
          sampleRate: 16000,
          getChannelData: (channel) => channel === 0 ? new Float32Array([1, 1]) : new Float32Array([1, 1])
        })
      }
    }
    globalThis.AudioContext = PromiseContext
    globalThis.OfflineAudioContext = undefined
    const stereo = await decodeAudioToMono(new ArrayBuffer(8))
    assert.ok(Math.abs(stereo.samples[0] - Math.SQRT2) < 1e-6)
    await assert.rejects(
      decodeAudioToMono('blob:https://localhost/voice', {
        fetchFn: async () => { throw new TypeError('Failed to fetch') }
      }),
      /transcription_audio_load_failed:Failed to fetch/
    )
  } finally {
    globalThis.AudioContext = saved.AudioContext
    globalThis.webkitAudioContext = saved.webkitAudioContext
    globalThis.OfflineAudioContext = saved.OfflineAudioContext
  }
})

test('web transcribe rejects unsupported languages without Whisper fallback', async () => {
  const manifest = manifestFixture()
  await assert.rejects(
    transcribeWithEngine({
      audio: new Float32Array(1600),
      language: 'ja',
      manifest,
      cacheStore: createModelCache({ caches: null }),
      fetchFn: fakeFetch,
      decodeAudio: async () => ({ samples: new Float32Array(1600), durationMs: 1000 })
    }),
    /transcription_model_unavailable:ja/
  )
})

test('transcription plugin exposes TinyASR catalog and deletion', async () => {
  const cacheStore = createModelCache({ caches: null })
  const manifest = manifestFixture('https://chat.test/models/stt/v1/')
  const api = (await transcriptionPlugin.client.context(testContext({})))(testContext({
    capabilities: { get: async () => ({ stt_models_base_url: 'https://chat.test/models/stt/v1/' }) }
  }))
  assert.deepEqual(api.modes(), ['fast'])
  assert.deepEqual(api.multilingualModels(), [])

  const catalog = await api.getAvailableModels({ manifest, cacheStore, fetchFn: fakeFetch })
  assert.deepEqual(catalog.map((model) => model.id), ['tinyasr-en-es-it-pt', 'tinyasr-fr-de'])
  assert.equal(catalog.find((model) => model.id === 'tinyasr-fr-de')?.downloaded, false)
  const downloadedModel = await api.downloadModel('tinyasr-fr-de', { manifest, cacheStore, fetchFn: fakeFetch })
  assert.equal(downloadedModel.id, 'tinyasr-fr-de')

  const downloaded = await api.getDownloadedModels({ manifest, cacheStore, fetchFn: fakeFetch })
  assert.deepEqual(downloaded.map((model) => model.id), ['tinyasr-fr-de'])
  assert.equal(await api.deleteModel('tinyasr-fr-de', { manifest, cacheStore, fetchFn: fakeFetch }), true)
  assert.deepEqual(await api.getDownloadedModels({ manifest, cacheStore, fetchFn: fakeFetch }), [])
})
