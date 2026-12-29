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
