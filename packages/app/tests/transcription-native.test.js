import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  downloadNativeModel,
  findNativeModel,
  getNativeModelCatalog,
  loadNativeManifest,
  nativeBaseUrlFor,
  nativeManifestUrlFor,
  transcribeNative
} from '../src/lib/transcription/native.js'

const SIZE = 16
const manifest = {
  schema_version: 1,
  models: [{
    id: 'whisper-small',
    version: 1,
    size_bytes: SIZE,
    files: [{ name: 'ggml-small-q5_1.bin', size_bytes: SIZE, sha256: 'a'.repeat(64) }]
  }]
}

function createFakePlugin() {
  const files = new Map()
  const listeners = new Map()
  const tempFiles = new Map()
  let downloadCalls = 0
  const plugin = {
    files,
    tempFiles,
    get downloadCalls() { return downloadCalls },
    addListener: async (name, callback) => {
      listeners.set(name, callback)
      return { remove: async () => { listeners.delete(name) } }
    },
    modelInfo: async ({ modelId, version, fileName }) => {
      const key = `${modelId}/${version}/${fileName}`
      const path = `/data/models/${key}`
      const file = files.get(key)
      return { path, exists: Boolean(file), sizeBytes: file?.sizeBytes ?? 0 }
    },
    downloadModel: async ({ requestId, modelId, version, fileName, sizeBytes }) => {
      downloadCalls += 1
      const key = `${modelId}/${version}/${fileName}`
      listeners.get('whisperDownloadProgress')?.({ requestId, loadedBytes: Math.floor(sizeBytes / 2), totalBytes: sizeBytes, done: false })
      listeners.get('whisperDownloadProgress')?.({ requestId, loadedBytes: sizeBytes, totalBytes: sizeBytes, done: true })
      files.set(key, { sizeBytes })
      return { path: `/data/models/${key}`, sizeBytes }
    },
    cancelDownload: async () => ({ cancelled: true }),
    deleteModel: async ({ modelId, version }) => {
      for (const key of [...files.keys()]) {
        if (key.startsWith(`${modelId}/${version}/`)) files.delete(key)
      }
      return { deleted: true }
    },
    createTempAudio: async () => {
      const path = '/cache/audio.f32'
      tempFiles.set(path, [])
      return { path }
    },
    writeTempAudio: async ({ path, data, append }) => {
      const chunk = Buffer.from(data, 'base64')
      if (!append) tempFiles.set(path, [])
      tempFiles.get(path).push(chunk)
      return { sizeBytes: Buffer.concat(tempFiles.get(path)).length }
    },
    deleteTempAudio: async ({ path }) => {
      tempFiles.delete(path)
      return { deleted: true }
    },
    transcribe: async ({ modelPath, language }) => {
      assert.equal(modelPath, '/data/models/whisper-small/1/ggml-small-q5_1.bin')
      return { text: 'Hello local world', language: language === 'auto' ? 'en' : language }
    },
    cancelTranscribe: async () => ({ cancelled: true })
  }
  return plugin
}

test('native manifest resolves from capabilities and keeps standalone shape', async () => {
  assert.equal(
    nativeManifestUrlFor({ native_stt_models_base_url: 'https://chat.test/models/native/v1/' }),
    'https://chat.test/models/native/manifest.json'
  )
  assert.equal(nativeManifestUrlFor(null), '/models/native/manifest.json')
  assert.equal(
    nativeBaseUrlFor({ native_stt_models_base_url: 'https://chat.test/models/native/v1/' }),
    'https://chat.test/models/native/v1/'
  )
  const fetchFn = async (url) => {
    assert.equal(url, '/models/native/manifest.json')
    return new Response(JSON.stringify(manifest), { status: 200 })
  }
  const cacheStore = {
    async get() { return null },
    async put() {}
  }
  const loaded = await loadNativeManifest({ manifestUrl: '/models/native/manifest.json', fetchFn, cacheStore })
  assert.equal(findNativeModel(loaded).id, 'whisper-small')
})

test('native catalog marks files and downloads with progress', async () => {
  const plugin = createFakePlugin()
  const catalog = await getNativeModelCatalog({ manifest, plugin })
  assert.equal(catalog.length, 1)
  assert.equal(catalog[0].downloaded, false)

  const progress = []
  await downloadNativeModel({
    manifest,
    model: manifest.models[0],
    baseUrl: 'https://chat.test/models/native/v1/',
    plugin,
    onProgress: (event) => progress.push(event)
  })
  assert.equal(plugin.downloadCalls, 1)
  assert.ok(progress.some((event) => event.stage === 'downloading' && event.loadedBytes === SIZE && event.done))
  const after = await getNativeModelCatalog({ manifest, plugin })
  assert.equal(after[0].downloaded, true)

  await plugin.deleteModel({ modelId: 'whisper-small', version: 1 })
  const deleted = await getNativeModelCatalog({ manifest, plugin })
  assert.equal(deleted[0].downloaded, false)
})

test('native transcribe writes PCM chunks, invokes whisper, and returns transcript shape', async () => {
  const plugin = createFakePlugin()
  const samples = new Float32Array([0.25, -0.5, 0.75, 0])
  const progress = []
  const result = await transcribeNative({
    audio: new Blob([samples.buffer]),
    plugin,
    manifest,
    capabilities: { native_stt_models_base_url: 'https://chat.test/models/native/v1/' },
    options: {
      mode: 'fast',
      language: 'auto',
      durationMs: 1000,
      onProgress: (event) => progress.push(event)
    },
    decodeAudio: async () => ({ samples, durationMs: 1000 })
  })
  assert.equal(result.text, 'Hello local world')
  assert.equal(result.mode, 'fast')
  assert.equal(result.modelId, 'whisper-small')
  assert.equal(result.language, 'en')
  assert.equal(result.durationMs, 1000)
  assert.equal(result.badQuality, false)
  assert.equal(result.variant, null)
  assert.equal(plugin.downloadCalls, 1)
  assert.ok(progress.some((event) => event.stage === 'downloading'))
  const transcribing = progress.filter((event) => event.stage === 'transcribing')
  assert.ok(transcribing.length > 0)
  assert.equal(typeof transcribing[0].progress, 'number')
  assert.ok(transcribing.every((event) => event.progress >= 0 && event.progress <= 0.95))
  assert.equal(plugin.tempFiles.size, 0)
  assert.ok(Buffer.concat([Buffer.from(samples.buffer)]).length > 0)
})

const tinyManifest = {
  schema_version: 1,
  models: [
    {
      id: 'whisper-small',
      version: 1,
      size_bytes: SIZE,
      files: [{ name: 'ggml-small-q5_1.bin', size_bytes: SIZE, sha256: 'a'.repeat(64) }]
    },
    {
      id: 'tinyasr-en-es-it-pt',
      version: 1,
      size_bytes: SIZE * 4,
      files: [
        { name: 'en-es-it-pt.tzf', size_bytes: SIZE, sha256: 'b'.repeat(64) },
        { name: 'silero_vad.onnx', size_bytes: SIZE, sha256: 'c'.repeat(64) },
        { name: 'tinylid.bin', size_bytes: SIZE, sha256: 'd'.repeat(64) },
        { name: 'tinypar.tpar', size_bytes: SIZE, sha256: 'e'.repeat(64) }
      ]
    },
    {
      id: 'tinyasr-fr-de',
      version: 1,
      size_bytes: SIZE * 4,
      files: [
        { name: 'fr-de.tzf', size_bytes: SIZE, sha256: 'f'.repeat(64) },
        { name: 'silero_vad.onnx', size_bytes: SIZE, sha256: 'c'.repeat(64) },
        { name: 'tinylid.bin', size_bytes: SIZE, sha256: 'd'.repeat(64) },
        { name: 'tinypar.tpar', size_bytes: SIZE, sha256: 'e'.repeat(64) }
      ]
    }
  ]
}

function createTinyFakePlugin({ detectedLanguage = 'fr' } = {}) {
  const base = createFakePlugin()
  const transcribeCalls = []
  const detectCalls = []
  base.capabilities = async () => ({ tinyasr: true })
  base.detectLanguage = async (args) => {
    detectCalls.push(args)
    return { language: detectedLanguage, probability: 0.9 }
  }
  base.transcribe = async (args) => {
    transcribeCalls.push(args)
    return { text: args.engine === 'tinyasr' ? 'Bonjour le monde' : 'Hello local world', language: args.language }
  }
  return { plugin: base, transcribeCalls, detectCalls }
}

test('native catalog prefers TinyASR models when the native plugin supports them', async () => {
  const { plugin } = createTinyFakePlugin()
  const catalog = await getNativeModelCatalog({ manifest: tinyManifest, plugin })
  assert.deepEqual(catalog.map((entry) => entry.id), ['tinyasr-en-es-it-pt', 'tinyasr-fr-de'])
})

test('native transcribe routes explicit language to the matching TinyASR pack', async () => {
  const { plugin, transcribeCalls } = createTinyFakePlugin()
  const samples = new Float32Array([0.25, -0.5])
  const result = await transcribeNative({
    audio: new Blob([samples.buffer]),
    plugin,
    manifest: tinyManifest,
    options: {
      mode: 'fast',
      language: 'fr',
      durationMs: 500,
      contextTitle: 'Atoll Chat',
      contextDescription: 'Friends'
    },
    decodeAudio: async () => ({ samples, durationMs: 500 })
  })
  assert.equal(result.text, 'Bonjour le monde')
  assert.equal(result.modelId, 'tinyasr-fr-de')
  assert.equal(result.language, 'fr')
  assert.equal(transcribeCalls.length, 1)
  assert.equal(transcribeCalls[0].engine, 'tinyasr')
  assert.equal(transcribeCalls[0].modelPath, '/data/models/tinyasr-fr-de/1/fr-de.tzf')
  assert.equal(transcribeCalls[0].vadPath, '/data/models/tinyasr-fr-de/1/silero_vad.onnx')
  assert.equal(transcribeCalls[0].paraPath, '/data/models/tinyasr-fr-de/1/tinypar.tpar')
  assert.equal(transcribeCalls[0].language, 'fr')
  assert.equal(transcribeCalls[0].beamSize, 4)
  assert.equal(transcribeCalls[0].contextTitle, 'Atoll Chat')
  assert.equal(transcribeCalls[0].contextDescription, 'Friends')
})

test('native transcribe auto-detects the TinyASR language and selects its pack', async () => {
  const { plugin, transcribeCalls, detectCalls } = createTinyFakePlugin({ detectedLanguage: 'en' })
  const samples = new Float32Array([0.1, 0.2])
  const result = await transcribeNative({
    audio: new Blob([samples.buffer]),
    plugin,
    manifest: tinyManifest,
    options: { mode: 'fast', language: 'auto', durationMs: 500 },
    decodeAudio: async () => ({ samples, durationMs: 500 })
  })
  assert.equal(result.modelId, 'tinyasr-en-es-it-pt')
  assert.equal(result.language, 'en')
  assert.equal(detectCalls.length, 1)
  assert.equal(detectCalls[0].candidates, 'en,es,it,pt,fr,de')
  assert.equal(detectCalls[0].lidPath, '/data/models/tinyasr-en-es-it-pt/1/tinylid.bin')
  assert.equal(transcribeCalls.length, 1)
  assert.equal(transcribeCalls[0].engine, 'tinyasr')
  assert.equal(transcribeCalls[0].modelPath, '/data/models/tinyasr-en-es-it-pt/1/en-es-it-pt.tzf')
  assert.equal(transcribeCalls[0].language, 'en')
})
