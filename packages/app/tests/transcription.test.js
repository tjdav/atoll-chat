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
  decodeAudioToMono,
  detectDtype,
  disposePipelineCache,
  matchModelFile,
  transcribeWithEngine
} from '../src/lib/transcription/inference.js'
import { isBadTranscript } from '../src/lib/transcription/quality-check.js'
import { manifestUrlFor, resolveModelForMode } from '../src/lib/transcription/models.js'

const manifestFixture = (baseUrl = 'https://chat.test/models/stt/v1/') => ({
  schema_version: 1,
  stt: {
    default_model: 'whisper-small',
    base_url: baseUrl,
    models: [
      {
        id: 'whisper-small',
        version: 1,
        size_bytes: 17,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'encoder_model_q4f16.onnx', size_bytes: 5, sha256: '0'.repeat(64) },
          { name: 'decoder_model_merged_q4f16.onnx', size_bytes: 10, sha256: '0'.repeat(64) }
        ]
      },
      {
        id: 'whisper-large-v3-turbo',
        version: 1,
        size_bytes: 19,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'encoder_model_q4f16.onnx', size_bytes: 7, sha256: '0'.repeat(64) },
          { name: 'decoder_model_merged_q4f16.onnx', size_bytes: 10, sha256: '0'.repeat(64) }
        ]
      },
      {
        id: 'whisper-large-v3',
        version: 1,
        size_bytes: 21,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'encoder_model_q4f16.onnx', size_bytes: 9, sha256: '0'.repeat(64) },
          { name: 'decoder_model_merged_q4f16.onnx', size_bytes: 10, sha256: '0'.repeat(64) }
        ]
      }
    ]
  }
})

const fileBodies = {
  'whisper-small/1/config.json': '{}',
  'whisper-small/1/encoder_model_q4f16.onnx': 'ENC01',
  'whisper-small/1/decoder_model_merged_q4f16.onnx': 'DECODER001',
  'whisper-large-v3-turbo/1/config.json': '{}',
  'whisper-large-v3-turbo/1/encoder_model_q4f16.onnx': 'TURBOEN',
  'whisper-large-v3-turbo/1/decoder_model_merged_q4f16.onnx': 'TURBODEC01',
  'whisper-large-v3/1/config.json': '{}',
  'whisper-large-v3/1/encoder_model_q4f16.onnx': 'LARGEEN01',
  'whisper-large-v3/1/decoder_model_merged_q4f16.onnx': 'LARGEDEC01'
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
  assert.equal(resolveModelForMode(manifest, 'fast').model.id, 'whisper-small')
  assert.equal(resolveModelForMode(manifest, 'multilingual').model.id, 'whisper-large-v3-turbo')
  assert.equal(resolveModelForMode(manifest, 'multilingual', 'large-v3').model.id, 'whisper-large-v3')
  assert.equal(resolveModelForMode(manifest, 'accurate').model.id, 'whisper-large-v3-turbo')
  const turboOnly = manifestFixture()
  turboOnly.stt.models = turboOnly.stt.models.filter((model) => model.id !== 'whisper-large-v3')
  assert.equal(resolveModelForMode(turboOnly, 'multilingual', 'large-v3').model.id, 'whisper-large-v3-turbo')
  assert.throws(() => resolveModelForMode({ stt: { models: [] } }, 'fast'), /transcription_model_unavailable/)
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
  assert.equal(manifest.stt.models.length, 3)

  const ensured = await ensureModelFiles({
    manifest,
    mode: 'fast',
    cacheStore,
    fetchFn: fakeFetch,
    onProgress: (event) => progress.push(event)
  })
  assert.equal(ensured.model.id, 'whisper-small')
  const downloading = progress.filter((event) => event.stage === 'downloading')
  assert.ok(downloading.some((event) => event.done))
  assert.ok(downloading.some((event) => event.file === 'encoder_model_q4f16.onnx' && event.loadedBytes > 0))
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
  assert.deepEqual(downloaded.map((model) => [model.id, model.mode, model.variant]), [['whisper-small', 'fast', null]])

  // The cached manifest is used when the network is unavailable.
  const offline = await loadManifest({
    manifestUrl: '/models/manifest.json',
    fetchFn: async () => { throw new Error('offline') },
    cacheStore
  })
  assert.equal(offline.stt.default_model, 'whisper-small')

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
  assert.equal(detectDtype([{ name: 'encoder_model_q4f16.onnx' }]), 'q4f16')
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
  const response = await virtualFetch('https://atoll-stt.invalid/whisper-small/1/onnx/encoder_model.onnx')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'ENC01')
  const missing = await virtualFetch('https://atoll-stt.invalid/whisper-small/1/onnx/nope.onnx')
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
  assert.equal(result.modelId, 'whisper-small')
  assert.equal(result.language, 'auto')
  assert.equal(result.badQuality, false)
  assert.equal(visited, 'ENC01')
  assert.equal(calls[0].task, 'automatic-speech-recognition')
  assert.equal(calls[0].modelId, 'whisper-small')
  assert.equal(calls[0].options.dtype, 'q4f16')
  assert.equal(calls[0].options.device, 'wasm')
  assert.equal(calls[1].audioLength, 1600)
  assert.equal(calls[1].runOptions.language, undefined)
  assert.equal(calls[1].runOptions.chunk_length_s, 30)
  assert.equal(fakeEnv.allowLocalModels, false)
  assert.equal(fakeEnv.remoteHost, 'https://atoll-stt.invalid/')
  assert.equal(fakeEnv.backends.onnx.wasm.numThreads, 1)
  assert.match(fakeEnv.backends.onnx.wasm.wasmPaths.wasm, /ort-wasm-simd-threaded\.asyncify\.wasm$/)
  assert.ok(progress.some((event) => event.stage === 'transcribing'))
})

test('cached STT inference reports loading instead of downloading', async () => {
  disposePipelineCache()
  const cacheStore = createModelCache({ caches: null })
  const manifest = manifestFixture('https://chat.test/models/stt/v1/')
  const progress = []
  const fakeEnv = { backends: { onnx: { wasm: {} } } }
  let pipelineOptions = null
  const fakePipeline = async (_task, _modelId, options) => {
    pipelineOptions = options
    await fakeEnv.fetch(`https://atoll-stt.invalid/whisper-small/${options.revision}/onnx/encoder_model.onnx`)
    return async () => ({ text: 'cached transcript' })
  }
  const run = () => transcribeWithEngine({
    audio: new Float32Array(1600),
    mode: 'fast',
    manifest,
    cacheStore,
    fetchFn: fakeFetch,
    loadTransformers: async () => ({ env: fakeEnv, pipeline: fakePipeline }),
    onProgress: (event) => progress.push(event),
    decodeAudio: async () => ({ samples: new Float32Array(1600), durationMs: 1200 })
  })

  await run()
  disposePipelineCache()
  progress.length = 0
  const result = await run()

  assert.equal(result.text, 'cached transcript')
  assert.equal(pipelineOptions.progress_callback, undefined)
  assert.equal(progress.some((event) => event.stage === 'downloading'), false)
  assert.ok(progress.some((event) => event.stage === 'loading'))
  const transcribing = progress.filter((event) => event.stage === 'transcribing')
  assert.ok(transcribing.length > 0)
  assert.equal(typeof transcribing[0].progress, 'number')
  assert.ok(transcribing.every((event) => event.progress >= 0 && event.progress <= 0.95))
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
    variant: 'large-v3',
    language: 'fr',
    durationMs: 1000,
    manifest,
    cacheStore,
    fetchFn: fakeFetch,
    loadTransformers: async () => ({ env: fakeEnv, pipeline: fakePipeline }),
    decodeAudio: async () => ({ samples: new Float32Array(800), durationMs: 1000 })
  })
  assert.equal(result.text, 'bonjour tout le monde')
  assert.equal(result.modelId, 'whisper-large-v3')
  assert.equal(result.variant, 'large-v3')
  assert.equal(captured.dtype, 'q4f16')
  assert.deepEqual(captured.runOptions, { task: 'transcribe', chunk_length_s: 30, stride_length_s: 5, language: 'fr' })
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

  assert.deepEqual(api.modes(), ['fast', 'multilingual'])
  assert.deepEqual(api.multilingualModels(), ['turbo', 'large-v3'])
  const result = await api.transcribe(new Float32Array(1600), {
    mode: 'fast',
    manifest,
    cacheStore,
    fetchFn: fakeFetch,
    loadTransformers: async () => ({ env: fakeEnv, pipeline: fakePipeline }),
    decodeAudio: async () => ({ samples: new Float32Array(1600), durationMs: 1000 })
  })
  assert.equal(result.text, 'plugin transcript')

  const catalog = await api.getAvailableModels({ manifest, cacheStore, fetchFn: fakeFetch })
  assert.equal(catalog.find((model) => model.id === 'whisper-large-v3')?.downloaded, false)
  const downloadedModel = await api.downloadModel('whisper-large-v3', { manifest, cacheStore, fetchFn: fakeFetch })
  assert.equal(downloadedModel.id, 'whisper-large-v3')

  const downloaded = await api.getDownloadedModels({ manifest, cacheStore, fetchFn: fakeFetch })
  assert.deepEqual(downloaded.map((model) => model.id).sort(), ['whisper-large-v3', 'whisper-small'])
  assert.equal(await api.deleteModel('fast', { manifest, cacheStore, fetchFn: fakeFetch }), true)
  assert.equal(await api.deleteModel('whisper-large-v3', { manifest, cacheStore, fetchFn: fakeFetch }), true)
  assert.deepEqual(await api.getDownloadedModels({ manifest, cacheStore, fetchFn: fakeFetch }), [])
})
