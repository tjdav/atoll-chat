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
  createVirtualFetch,
  detectDtype,
  disposePipelineCache,
  matchModelFile,
  transcribeWithEngine
} from '../src/lib/transcription/inference.js'
import { isBadTranscript } from '../src/lib/transcription/quality-check.js'
import { manifestUrlFor, resolveModelForMode } from '../src/lib/transcription/models.js'

const encoder = new TextEncoder()

const manifestFixture = (baseUrl = 'https://chat.test/models/stt/v1/') => ({
  schema_version: 1,
  stt: {
    default_model: 'moonshine-tiny',
    base_url: baseUrl,
    models: [
      {
        id: 'moonshine-tiny',
        version: 1,
        size_bytes: 17,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'encoder_model.onnx', size_bytes: 5, sha256: '0'.repeat(64) },
          { name: 'decoder_model_merged.onnx', size_bytes: 10, sha256: '0'.repeat(64) }
        ]
      },
      {
        id: 'whisper-tiny',
        version: 2,
        size_bytes: 9,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'encoder_model_quantized.onnx', size_bytes: 3, sha256: '0'.repeat(64) },
          { name: 'decoder_model_merged_quantized.onnx', size_bytes: 4, sha256: '0'.repeat(64) }
        ]
      }
    ]
  }
})

const fileBodies = {
  'moonshine-tiny/1/config.json': '{}',
  'moonshine-tiny/1/encoder_model.onnx': 'ENC01',
  'moonshine-tiny/1/decoder_model_merged.onnx': 'DECODER001',
  'whisper-tiny/2/config.json': '{}',
  'whisper-tiny/2/encoder_model_quantized.onnx': 'ENC',
  'whisper-tiny/2/decoder_model_merged_quantized.onnx': 'DECD'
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

test('transcription manifest URL resolves from capabilities and model modes map to ids', () => {
  assert.equal(
    manifestUrlFor({ stt_models_base_url: 'http://127.0.0.1:8080/models/stt/v1/' }),
    'http://127.0.0.1:8080/models/manifest.json'
  )
  assert.equal(manifestUrlFor(null), '/models/manifest.json')
  const manifest = manifestFixture()
  assert.equal(resolveModelForMode(manifest, 'fast').model.id, 'moonshine-tiny')
  assert.equal(resolveModelForMode(manifest, 'multilingual').model.id, 'whisper-tiny')
  assert.throws(() => resolveModelForMode(manifest, 'accurate'), /transcription_model_unavailable/)
})

test('quality-check flags empty and implausibly short transcripts', () => {
  assert.equal(isBadTranscript('', 1000), true)
  assert.equal(isBadTranscript('   ', 1000), true)
  assert.equal(isBadTranscript('hi', 20_000), true)
  assert.equal(isBadTranscript('hello there friend', 3000), false)
})

test('model loader downloads files with progress, lists and deletes cached models', async () => {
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
  assert.equal(ensured.model.id, 'moonshine-tiny')
  assert.ok(progress.some((event) => event.stage === 'downloading' && event.done))
  assert.ok(progress.some((event) => event.file === 'encoder_model.onnx' && event.loadedBytes > 0))

  const downloaded = await getDownloadedModels({ manifest, cacheStore })
  assert.deepEqual(downloaded.map((model) => [model.id, model.mode]), [['moonshine-tiny', 'fast']])

  // The cached manifest is used when the network is unavailable.
  const offline = await loadManifest({
    manifestUrl: '/models/manifest.json',
    fetchFn: async () => { throw new Error('offline') },
    cacheStore
  })
  assert.equal(offline.stt.default_model, 'moonshine-tiny')

  assert.equal(await deleteModel('fast', { manifest, cacheStore }), true)
  assert.deepEqual(await getDownloadedModels({ manifest, cacheStore }), [])
  assert.equal(await deleteModel('missing-model', { manifest, cacheStore }), false)
})

test('model file matching handles flat names, folder encoding and dtype suffixes', () => {
  const files = [
    { name: 'config.json' },
    { name: 'onnx__encoder_model_quantized.onnx' },
    { name: 'encoder_model.onnx' }
  ]
  assert.equal(matchModelFile(files, 'config.json').name, 'config.json')
  assert.equal(matchModelFile(files, 'onnx/encoder_model_quantized.onnx').name, 'onnx__encoder_model_quantized.onnx')
  assert.equal(matchModelFile(files, 'onnx/encoder_model.onnx').name, 'encoder_model.onnx')
  assert.equal(detectDtype(files), 'q8')
  assert.equal(detectDtype([{ name: 'encoder_model.onnx' }]), 'fp32')
})

test('virtual fetch serves cached model bytes for transformers.js', async () => {
  const cacheStore = createModelCache({ caches: null })
  const manifest = manifestFixture('https://chat.test/models/stt/v1/')
  await ensureModelFiles({
    manifest,
    mode: 'fast',
    manifestBaseUrl: manifest.stt.base_url,
    cacheStore,
    fetchFn: fakeFetch
  })
  const virtualFetch = createVirtualFetch({
    manifest,
    cacheStore,
    fetchFn: fakeFetch,
    baseUrl: manifest.stt.base_url
  })
  const response = await virtualFetch('https://atoll-stt.invalid/moonshine-tiny/1/onnx/encoder_model.onnx')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'ENC01')
  const missing = await virtualFetch('https://atoll-stt.invalid/moonshine-tiny/1/onnx/nope.onnx')
  assert.equal(missing.status, 404)
})

test('STT inference loads the pipeline through cached files and returns a transcript', async () => {
  disposePipelineCache()
  const cacheStore = createModelCache({ caches: null })
  const manifest = manifestFixture('https://chat.test/models/stt/v1/')
  const calls = []
  const progress = []
  const fakeEnv = {
    allowLocalModels: true,
    allowRemoteModels: false,
    useBrowserCache: true,
    useFSCache: true,
    useWasmCache: true,
    backends: { onnx: { wasm: {} } }
  }
  let visited = null
  const fakePipeline = async (task, modelId, options) => {
    calls.push({ task, modelId, options })
    // Verify the virtual fetch can hand transformers.js the cached model bytes.
    const res = await fakeEnv.fetch(`https://atoll-stt.invalid/${modelId}/${options.revision}/onnx/encoder_model.onnx`)
    visited = await res.text()
    return async (audio, runOptions) => {
      calls.push({ audioLength: audio.length, runOptions })
      return { text: '  Hello from local STT  ' }
    }
  }
  const result = await transcribeWithEngine({
    audio: new Float32Array(1600),
    mode: 'fast',
    manifest,
    manifestBaseUrl: manifest.stt.base_url,
    cacheStore,
    fetchFn: fakeFetch,
    loadTransformers: async () => ({ env: fakeEnv, pipeline: fakePipeline }),
    onProgress: (event) => progress.push(event),
    decodeAudio: async () => ({ samples: new Float32Array(1600), durationMs: 1200 })
  })

  assert.equal(result.text, 'Hello from local STT')
  assert.equal(result.mode, 'fast')
  assert.equal(result.modelId, 'moonshine-tiny')
  assert.equal(result.badQuality, false)
  assert.equal(visited, 'ENC01')
  assert.equal(calls[0].task, 'automatic-speech-recognition')
  assert.equal(calls[0].modelId, 'moonshine-tiny')
  assert.equal(calls[0].options.dtype, 'fp32')
  assert.equal(calls[0].options.device, 'wasm')
  assert.equal(calls[1].audioLength, 1600)
  assert.equal(calls[1].runOptions.language, undefined)
  assert.equal(fakeEnv.allowLocalModels, false)
  assert.equal(fakeEnv.remoteHost, 'https://atoll-stt.invalid/')
  assert.equal(fakeEnv.backends.onnx.wasm.numThreads, 1)
  assert.match(fakeEnv.backends.onnx.wasm.wasmPaths.wasm, /ort-wasm-simd-threaded\.wasm$/)
  assert.ok(progress.some((event) => event.stage === 'transcribing'))
})

test('multilingual mode uses the quantized dtype and passes language options', async () => {
  disposePipelineCache()
  const cacheStore = createModelCache({ caches: null })
  const manifest = manifestFixture('https://chat.test/models/stt/v1/')
  let captured = null
  const fakeEnv = { backends: { onnx: { wasm: {} } } }
  const fakePipeline = async (_task, _modelId, options) => {
    captured = options
    return async (_audio, runOptions) => {
      captured = { ...captured, runOptions }
      return { text: 'bonjour tout le monde' }
    }
  }
  const result = await transcribeWithEngine({
    audio: new Float32Array(800),
    mode: 'multilingual',
    language: 'fr',
    durationMs: 1000,
    manifest,
    cacheStore,
    fetchFn: fakeFetch,
    loadTransformers: async () => ({ env: fakeEnv, pipeline: fakePipeline }),
    decodeAudio: async () => ({ samples: new Float32Array(800), durationMs: 1000 })
  })
  assert.equal(result.text, 'bonjour tout le monde')
  assert.equal(captured.dtype, 'q8')
  assert.deepEqual(captured.runOptions, { task: 'transcribe', language: 'fr' })
})

test('transcription plugin exposes transcribe, model listing and deletion with injected deps', async () => {
  disposePipelineCache()
  const cacheStore = createModelCache({ caches: null })
  const manifest = manifestFixture('https://chat.test/models/stt/v1/')
  const fakeEnv = { backends: { onnx: { wasm: {} } } }
  const fakePipeline = async () => async () => ({ text: 'plugin transcript' })
  const api = (await transcriptionPlugin.client.context({}))({
    capabilities: { get: async () => ({ stt_models_base_url: 'https://chat.test/models/stt/v1/' }) }
  })

  assert.deepEqual(api.modes(), ['fast', 'accurate', 'multilingual'])
  const result = await api.transcribe(new Float32Array(1600), {
    mode: 'fast',
    manifest,
    cacheStore,
    fetchFn: fakeFetch,
    loadTransformers: async () => ({ env: fakeEnv, pipeline: fakePipeline }),
    decodeAudio: async () => ({ samples: new Float32Array(1600), durationMs: 1000 })
  })
  assert.equal(result.text, 'plugin transcript')
  const downloaded = await api.getDownloadedModels({ manifest, cacheStore, fetchFn: fakeFetch })
  assert.equal(downloaded.length, 1)
  assert.equal(downloaded[0].id, 'moonshine-tiny')
  assert.equal(await api.deleteModel('fast', { manifest, cacheStore, fetchFn: fakeFetch }), true)
  assert.deepEqual(await api.getDownloadedModels({ manifest, cacheStore, fetchFn: fakeFetch }), [])
})
