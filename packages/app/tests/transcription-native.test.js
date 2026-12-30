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
const commonFiles = [
  { name: 'silero_vad.onnx', size_bytes: SIZE, sha256: 'c'.repeat(64) },
  { name: 'tinylid.bin', size_bytes: SIZE, sha256: 'd'.repeat(64) },
  { name: 'tinypar.tpar', size_bytes: SIZE, sha256: 'e'.repeat(64) }
]
const manifest = {
  schema_version: 1,
  models: [
    {
      id: 'tinyasr-en-es-it-pt',
      version: 1,
      size_bytes: SIZE * 4,
      files: [{ name: 'en-es-it-pt.tzf', size_bytes: SIZE, sha256: 'b'.repeat(64) }, ...commonFiles]
    },
    {
      id: 'tinyasr-fr-de',
      version: 1,
      size_bytes: SIZE * 4,
      files: [{ name: 'fr-de.tzf', size_bytes: SIZE, sha256: 'f'.repeat(64) }, ...commonFiles]
    }
  ]
}

function createFakePlugin({ detectedLanguage = 'en', preseed = [] } = {}) {
  const files = new Map()
  const listeners = new Map()
  const tempFiles = new Map()
  const transcribeCalls = []
  const detectCalls = []
  let downloadCalls = 0
  for (const model of manifest.models) {
    if (!preseed.includes(model.id)) continue
    for (const file of model.files) {
      files.set(`${model.id}/${model.version}/${file.name}`, { sizeBytes: file.size_bytes })
    }
  }
  const plugin = {
    files,
    tempFiles,
    transcribeCalls,
    detectCalls,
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
    capabilities: async () => ({ tinyasr: true }),
    detectLanguage: async (args) => {
      detectCalls.push(args)
      return { language: detectedLanguage, probability: 0.9 }
    },
    transcribe: async (args) => {
      transcribeCalls.push(args)
      listeners.get('whisperTranscribeProgress')?.({ requestId: args.requestId, text: 'Bonjour' })
      listeners.get('whisperTranscribeProgress')?.({ requestId: args.requestId, text: 'Bonjour le monde' })
      return { text: 'Bonjour le monde', language: args.language }
    },
    cancelTranscribe: async () => ({ cancelled: true })
  }
  return plugin
}

test('native manifest resolves from capabilities and finds TinyASR models', async () => {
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
  assert.equal(findNativeModel(loaded).id, 'tinyasr-en-es-it-pt')
  assert.equal(findNativeModel(loaded, 'tinyasr-fr-de').id, 'tinyasr-fr-de')
})

test('native catalog marks files and downloads with progress', async () => {
  const plugin = createFakePlugin()
  const catalog = await getNativeModelCatalog({ manifest, plugin })
  assert.deepEqual(catalog.map((entry) => entry.id), ['tinyasr-en-es-it-pt', 'tinyasr-fr-de'])
  assert.equal(catalog[0].downloaded, false)

  const progress = []
  await downloadNativeModel({
    manifest,
    model: manifest.models[0],
    baseUrl: 'https://chat.test/models/native/v1/',
    plugin,
    onProgress: (event) => progress.push(event)
  })
  assert.equal(plugin.downloadCalls, 4)
  assert.ok(progress.some((event) => event.stage === 'downloading' && event.done))
  const after = await getNativeModelCatalog({ manifest, plugin })
  assert.equal(after[0].downloaded, true)

  await plugin.deleteModel({ modelId: 'tinyasr-en-es-it-pt', version: 1 })
  const deleted = await getNativeModelCatalog({ manifest, plugin })
  assert.equal(deleted[0].downloaded, false)
})

test('native transcribe routes explicit language and streams partial text', async () => {
  const plugin = createFakePlugin()
  const samples = new Float32Array([0.25, -0.5, 0.75, 0])
  const progress = []
  const partials = []
  const result = await transcribeNative({
    audio: new Blob([samples.buffer]),
    plugin,
    manifest,
    capabilities: { native_stt_models_base_url: 'https://chat.test/models/native/v1/' },
    options: {
      language: 'fr',
      durationMs: 1000,
      contextTitle: 'Atoll Chat',
      contextDescription: 'Friends',
      onProgress: (event) => progress.push(event),
      onPartial: (text) => partials.push(text)
    },
    decodeAudio: async () => ({ samples, durationMs: 1000 })
  })
  assert.equal(result.text, 'Bonjour le monde')
  assert.equal(result.mode, 'fast')
  assert.equal(result.modelId, 'tinyasr-fr-de')
  assert.equal(result.language, 'fr')
  assert.equal(result.durationMs, 1000)
  assert.equal(result.badQuality, false)
  assert.equal(result.variant, null)
  assert.deepEqual(partials, ['Bonjour', 'Bonjour le monde'])
  assert.equal(plugin.transcribeCalls.length, 1)
  assert.equal(plugin.transcribeCalls[0].engine, 'tinyasr')
  assert.equal(plugin.transcribeCalls[0].modelPath, '/data/models/tinyasr-fr-de/1/fr-de.tzf')
  assert.equal(plugin.transcribeCalls[0].vadPath, '/data/models/tinyasr-fr-de/1/silero_vad.onnx')
  assert.equal(plugin.transcribeCalls[0].paraPath, '/data/models/tinyasr-fr-de/1/tinypar.tpar')
  assert.equal(plugin.transcribeCalls[0].language, 'fr')
  assert.equal(plugin.transcribeCalls[0].beamSize, 4)
  assert.equal(plugin.transcribeCalls[0].contextTitle, 'Atoll Chat')
  assert.equal(plugin.transcribeCalls[0].contextDescription, 'Friends')
  assert.ok(plugin.transcribeCalls[0].requestId)
  assert.equal(plugin.tempFiles.size, 0)
})

test('native transcribe auto-detects language without downloading every pack', async () => {
  const plugin = createFakePlugin({ detectedLanguage: 'en', preseed: ['tinyasr-en-es-it-pt'] })
  const samples = new Float32Array([0.1, 0.2])
  const progress = []
  const result = await transcribeNative({
    audio: new Blob([samples.buffer]),
    plugin,
    manifest,
    options: { language: 'auto', durationMs: 500, onProgress: (event) => progress.push(event) },
    decodeAudio: async () => ({ samples, durationMs: 500 })
  })
  assert.equal(result.modelId, 'tinyasr-en-es-it-pt')
  assert.equal(result.language, 'en')
  assert.equal(plugin.downloadCalls, 0)
  assert.ok(progress.some((event) => event.stage === 'detecting'))
  assert.equal(plugin.detectCalls.length, 1)
  assert.equal(plugin.detectCalls[0].candidates, 'en,es,it,pt,fr,de')
  assert.equal(plugin.detectCalls[0].lidPath, '/data/models/tinyasr-en-es-it-pt/1/tinylid.bin')
  assert.equal(plugin.transcribeCalls.length, 1)
  assert.equal(plugin.transcribeCalls[0].modelPath, '/data/models/tinyasr-en-es-it-pt/1/en-es-it-pt.tzf')
  assert.equal(plugin.transcribeCalls[0].language, 'en')
})

test('native transcribe auto-detect downloads only the detected pack when needed', async () => {
  const plugin = createFakePlugin({ detectedLanguage: 'fr', preseed: ['tinyasr-en-es-it-pt'] })
  const samples = new Float32Array([0.1, 0.2])
  const result = await transcribeNative({
    audio: new Blob([samples.buffer]),
    plugin,
    manifest,
    options: { language: 'auto', durationMs: 500 },
    decodeAudio: async () => ({ samples, durationMs: 500 })
  })
  assert.equal(result.modelId, 'tinyasr-fr-de')
  assert.equal(result.language, 'fr')
  assert.equal(plugin.downloadCalls, 4)
  assert.equal(plugin.transcribeCalls[0].modelPath, '/data/models/tinyasr-fr-de/1/fr-de.tzf')
})
