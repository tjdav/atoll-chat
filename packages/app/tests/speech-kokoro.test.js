import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import speechPlugin from '../src/plugins/speech-plugin.js'
import {
  createModelCache,
  ensureModelById,
  loadManifest,
  TTS_CACHE_NAME
} from '../src/lib/transcription/model-loader.js'
import {
  createKokoroEngine,
  KOKORO_MODEL_ID,
  languageForVoice,
  phonemizeForKokoro,
  voiceIdsFromManifest
} from '../src/lib/speech/kokoro.js'
import { segmentSentences } from '../src/lib/speech/segmentation.js'

const manifestFixture = (baseUrl = 'https://chat.test/models/tts/v1/') => ({
  schema_version: 1,
  tts: {
    default_model: KOKORO_MODEL_ID,
    base_url: baseUrl,
    models: [
      {
        id: KOKORO_MODEL_ID,
        version: 1,
        size_bytes: 10 + 4096 + 4096,
        files: [
          { name: 'config.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'tokenizer.json', size_bytes: 2, sha256: '0'.repeat(64) },
          { name: 'onnx__model_quantized.onnx', size_bytes: 5, sha256: '0'.repeat(64) },
          { name: 'voices__af_heart.bin', size_bytes: 4096, sha256: '0'.repeat(64) },
          { name: 'voices__ff_siwis.bin', size_bytes: 4096, sha256: '0'.repeat(64) }
        ]
      }
    ]
  }
})

const fakeTtsFetch = async (url) => {
  const href = String(url)
  if (href.endsWith('/models/manifest.json')) {
    return new Response(JSON.stringify(manifestFixture()), { status: 200 })
  }
  const match = href.match(/\/models\/tts\/v1\/(.+)$/)
  if (match) {
    const key = decodeURIComponent(match[1])
    if (key.endsWith('/config.json') || key.endsWith('/tokenizer.json')) {
      return new Response('{}', { status: 200 })
    }
    if (key.endsWith('/onnx__model_quantized.onnx')) return new Response('MODEL', { status: 200 })
    if (key.endsWith('.bin')) return new Response(new Uint8Array(4096), { status: 200 })
  }
  return new Response('missing', { status: 404 })
}

test('sentence segmentation splits playback into readable chunks', () => {
  assert.deepEqual(segmentSentences('Hello there. How are you? Fine!'), ['Hello there.', 'How are you?', 'Fine!'])
  assert.deepEqual(segmentSentences('  '), [])
  assert.deepEqual(segmentSentences('No punctuation'), ['No punctuation'])
})

test('Kokoro manifest voices and language mapping are derived locally', () => {
  const manifest = manifestFixture()
  assert.deepEqual(voiceIdsFromManifest(manifest), ['af_heart', 'ff_siwis'])
  assert.equal(languageForVoice('af_heart'), 'en-us')
  assert.equal(languageForVoice('ff_siwis'), 'fr-fr')
  assert.equal(languageForVoice('zf_xiaobei'), 'cmn')
})

test('Kokoro phonemizer uses the voice language and normalizes output', async () => {
  const calls = []
  const phonemes = await phonemizeForKokoro('Bonjour « monde »', 'ff_siwis', async (text, language) => {
    calls.push({ text, language })
    return ['bɔ̃ʒuʁ']
  })
  assert.deepEqual(calls, [{ text: 'Bonjour " monde "', language: 'fr' }])
  assert.equal(phonemes, 'bɔ̃ʒuʁ')
})

test('Kokoro engine downloads its TTS model, loads voices and synthesizes locally', async () => {
  const cacheStore = createModelCache({ caches: null, name: TTS_CACHE_NAME })
  const manifest = await loadManifest({
    manifestUrl: 'https://chat.test/models/manifest.json',
    fetchFn: fakeTtsFetch,
    cacheStore
  })
  const model = manifest.tts.models[0]
  assert.equal(model.id, KOKORO_MODEL_ID)
  await ensureModelById({
    manifest,
    kind: 'tts',
    modelId: KOKORO_MODEL_ID,
    cacheStore,
    fetchFn: fakeTtsFetch
  })

  const tensorCalls = []
  class FakeTensor {
    constructor(type, data, dims) {
      this.type = type
      this.data = data
      this.dims = dims
      tensorCalls.push({ type, data, dims })
    }
  }
  let modelInputs = null
  const fakeEnv = { backends: { onnx: { wasm: {} } } }
  const fakeTransformers = {
    env: fakeEnv,
    Tensor: FakeTensor,
    StyleTextToSpeech2Model: {
      from_pretrained: async () => async (inputs) => {
        modelInputs = inputs
        return { waveform: { data: new Float32Array(240).fill(0.25), sampling_rate: 24000 } }
      }
    },
    AutoTokenizer: {
      from_pretrained: async () => (text) => {
        assert.equal(text, 'həlˈəʊ')
        return { input_ids: { dims: [1, 4] } }
      }
    }
  }
  const engine = await createKokoroEngine({
    manifest,
    baseUrl: manifest.tts.base_url,
    modelId: KOKORO_MODEL_ID,
    cacheStore,
    fetchFn: fakeTtsFetch,
    loadTransformers: async () => fakeTransformers,
    loadPhonemizer: async () => async () => ['həlˈəʊ']
  })
  try {
    const result = await engine.synthesize('Hello world.', { voice: 'af_heart', speed: 1.25 })
    assert.equal(result.sampleRate, 24000)
    assert.equal(result.samples.length, 240)
    assert.equal(modelInputs.speed.data[0], 1.25)
    assert.equal(modelInputs.style.dims.join(','), '1,256')
    assert.equal(modelInputs.style.data.length, 256)
    assert.equal(fakeEnv.backends.onnx.wasm.numThreads, 1)
    assert.equal(tensorCalls.length, 2)
  } finally {
    engine.dispose()
  }
})

test('speech plugin selects Kokoro on desktop and exposes its model state', async () => {
  const previousFetch = globalThis.fetch
  const previousAudioContext = globalThis.AudioContext
  globalThis.AudioContext = class FakeAudioContext {}
  globalThis.fetch = fakeTtsFetch
  try {
    const speech = (await speechPlugin.client.context(testContext({})))(testContext({
      platform: { category: () => 'desktop', isNative: false, runtime: 'web' },
      capabilities: {
        get: async () => ({
          tts_models_base_url: 'https://chat.test/models/tts/v1/',
          tts_default_model: 'kokoro-82m',
          tts_models: [{
            id: 'kokoro-82m',
            version: 1,
            languages: ['en-us', 'fr-fr'],
            voices: [
              { id: 'af_heart', language: 'en-us', gender: 'Female' },
              { id: 'ff_siwis', language: 'fr-fr', gender: 'Female' }
            ]
          }]
        })
      }
    }))
    assert.equal(speech.availability(), 'unknown')
    assert.equal(await speech.ready(), 'available')
    assert.equal(speech.availability(), 'available')
    assert.deepEqual(speech.voices().map((voice) => voice.id), ['af_heart', 'ff_siwis'])
    const info = await speech.getModelInfo()
    assert.equal(info.backend, 'kokoro')
    assert.equal(info.modelId, 'kokoro-82m')
    assert.equal(info.downloaded, false)
    assert.ok(info.sizeBytes > 0)
    assert.equal(await speech.deleteModel(), true)
    assert.equal((await speech.getModelInfo()).downloaded, false)
  } finally {
    globalThis.fetch = previousFetch
    if (previousAudioContext === undefined) delete globalThis.AudioContext
    else globalThis.AudioContext = previousAudioContext
  }
})

test('speech plugin keeps system speech on mobile without loading Kokoro', async () => {
  const previousSynth = globalThis.speechSynthesis
  const previousUtterance = globalThis.SpeechSynthesisUtterance
  const previousFetch = globalThis.fetch
  let fetched = 0
  globalThis.speechSynthesis = {
    getVoices: () => [{ name: 'System Voice' }],
    speaking: false,
    speak: () => {},
    cancel: () => {}
  }
  globalThis.SpeechSynthesisUtterance = class {}
  globalThis.fetch = async () => {
    fetched += 1
    return new Response('missing', { status: 404 })
  }
  try {
    const speech = (await speechPlugin.client.context(testContext({})))(testContext({
      platform: { category: () => 'mobile' },
      capabilities: { get: async () => ({ tts_models_base_url: 'https://chat.test/models/tts/v1/' }) }
    }))
    assert.equal(await speech.ready(), 'available')
    assert.equal(speech.voices().length, 1)
    assert.equal(await speech.getModelInfo(), null)
    assert.equal(fetched, 0)
  } finally {
    globalThis.fetch = previousFetch
    if (previousSynth === undefined) delete globalThis.speechSynthesis
    else globalThis.speechSynthesis = previousSynth
    if (previousUtterance === undefined) delete globalThis.SpeechSynthesisUtterance
    else globalThis.SpeechSynthesisUtterance = previousUtterance
  }
})
