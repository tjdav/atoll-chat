import {
  downloadModelFile,
  kindBaseUrl,
  findModelEntry,
  modelFileUrl
} from '../transcription/model-loader.js'
import { detectDtype, matchModelFile } from '../transcription/inference.js'

export const KOKORO_MODEL_ID = 'kokoro-82m'
export const KOKORO_VIRTUAL_ORIGIN = 'https://atoll-tts.invalid/'
export const KOKORO_SAMPLE_RATE = 24000
export const KOKORO_DEFAULT_VOICE = 'af_heart'

const VOICE_LANGUAGES = Object.freeze({
  a: 'en-us',
  b: 'en-gb',
  e: 'es',
  f: 'fr-fr',
  h: 'hi',
  i: 'it',
  j: 'ja',
  p: 'pt-br',
  z: 'cmn'
})

// eSpeak-ng voice identifiers used by the bundled espeak-phonemizer data.
const ESPEAK_VOICES = Object.freeze({
  a: 'en-us',
  b: 'en-gb-x-rp',
  e: 'es',
  f: 'fr',
  h: 'hi',
  i: 'it',
  j: 'en-us',
  p: 'pt-br',
  z: 'en-us'
})

export function languageForVoice(voiceId) {
  const prefix = String(voiceId || KOKORO_DEFAULT_VOICE).slice(0, 1).toLowerCase()
  return VOICE_LANGUAGES[prefix] ?? 'en-us'
}

export function espeakVoiceForVoice(voiceId) {
  const prefix = String(voiceId || KOKORO_DEFAULT_VOICE).slice(0, 1).toLowerCase()
  return ESPEAK_VOICES[prefix] ?? 'en-us'
}

export function voiceIdsFromManifest(manifest, modelId = KOKORO_MODEL_ID) {
  const model = findModelEntry(manifest, 'tts', modelId)
  if (!model) return []
  const ids = []
  for (const file of model.files ?? []) {
    const name = String(file?.name ?? '')
    const match = name.match(/(?:^|\/)(?:voices__|voices\/)?([abefhijpz][fm]_[A-Za-z0-9_-]+)\.bin$/)
    if (match) ids.push(match[1])
  }
  return [...new Set(ids)].sort()
}

const normalizeText = (text) => String(text ?? '')
  .replace(/[‘’]/g, "'")
  .replace(/[“”«»]/g, '"')
  .replace(/[、，：；]/g, ', ')
  .replace(/[。！？]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const normalizePhonemes = (value) => String(value ?? '')
  .replace(/kəkˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
  .replace(/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ')
  .replace(/ʲ/g, 'j')
  .replace(/r/g, 'ɹ')
  .replace(/x/g, 'k')
  .replace(/ɬ/g, 'l')
  .trim()

/** Text → phoneme string in the voice's language via eSpeak (local WASM). */
export async function phonemizeForKokoro(text, voiceId, phonemizeFn) {
  const espeakVoice = espeakVoiceForVoice(voiceId)
  const normalized = normalizeText(text)
  if (!normalized) return ''
  const chunks = await phonemizeFn(normalized, espeakVoice)
  return normalizePhonemes(Array.isArray(chunks) ? chunks.join(' ') : String(chunks ?? ''))
}

function defaultWasmPaths() {
  return {
    mjs: '/assets/ort/ort-wasm-simd-threaded.asyncify.mjs',
    wasm: '/assets/ort/ort-wasm-simd-threaded.asyncify.wasm'
  }
}

async function defaultLoadTransformers() {
  return import('@huggingface/transformers')
}

async function defaultLoadPhonemizer() {
  const espeak = await import('espeak-phonemizer')
  let initPromise = null
  return async (text, espeakVoice) => {
    if (!initPromise) {
      initPromise = espeak.initialize('/assets/tts/espeak')
    }
    await initPromise
    await espeak.setVoice(espeakVoice || 'en-us')
    const segments = espeak.getPhonemes(text)
    if (Array.isArray(segments)) {
      return segments.map((segment) => segment?.phonemes ?? '').filter(Boolean)
    }
    return String(segments ?? '')
  }
}

/**
 * Virtual fetch for the TTS model cache. transformers.js and the Kokoro voice
 * loader request repo paths; the manifest maps them to flat cached files.
 */
export function createTtsVirtualFetch({
  manifest,
  model,
  cacheStore,
  fetchFn = globalThis.fetch,
  baseUrl = null,
  signal,
  onProgress
}) {
  const root = kindBaseUrl(manifest, 'tts', baseUrl)
  return async (input, init = {}) => {
    const url = new URL(String(input), KOKORO_VIRTUAL_ORIGIN)
    if (url.hostname !== 'atoll-tts.invalid') {
      return fetchFn(input, init)
    }
    const segments = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
    const modelId = segments[0]
    if (modelId !== model.id) return new Response('Not found', { status: 404 })
    const requestedPath = segments.slice(2).join('/')
    const file = matchModelFile(model.files ?? [], requestedPath)
    if (!file) return new Response('Not found', { status: 404 })
    const fileUrl = modelFileUrl(root, model, file)
    let cached = await cacheStore.get(fileUrl)
    if (!cached) {
      try {
        await downloadModelFile({
          url: fileUrl,
          file,
          cacheStore,
          fetchFn,
          signal,
          onProgress,
          modelId: model.id,
          kind: 'tts'
        })
        cached = await cacheStore.get(fileUrl)
      } catch {
        cached = null
      }
    }
    if (!cached) return new Response('Not found', { status: 404 })
    const bytes = new Uint8Array(await cached.arrayBuffer())
    const headers = new Headers(cached.headers)
    headers.set('content-length', String(bytes.byteLength))
    if (!headers.get('content-type')) headers.set('content-type', 'application/octet-stream')
    return new Response(bytes, { status: 200, headers })
  }
}

/**
 * Loads the Kokoro-82M ONNX model and tokenizer from the local model cache and
 * returns a local synthesis function. No message text leaves the device.
 */
export async function createKokoroEngine({
  manifest,
  modelId = KOKORO_MODEL_ID,
  baseUrl = null,
  cacheStore,
  fetchFn = globalThis.fetch,
  loadTransformers = defaultLoadTransformers,
  loadPhonemizer = defaultLoadPhonemizer,
  signal,
  onProgress,
  wasmPaths = null,
  device = 'wasm'
} = {}) {
  const model = findModelEntry(manifest, 'tts', modelId)
  if (!model) {
    const error = new Error(`kokoro_model_unavailable:${modelId}`)
    error.code = 'kokoro_model_unavailable'
    throw error
  }
  const virtualFetch = createTtsVirtualFetch({
    manifest,
    model,
    cacheStore,
    fetchFn,
    baseUrl,
    signal,
    onProgress
  })
  const transformers = await loadTransformers()
  const { env, StyleTextToSpeech2Model, AutoTokenizer, Tensor } = transformers
  env.allowLocalModels = false
  env.allowRemoteModels = true
  env.useBrowserCache = false
  env.useFSCache = false
  env.useWasmCache = false
  env.remoteHost = KOKORO_VIRTUAL_ORIGIN
  env.remotePathTemplate = '{model}/{revision}'
  env.fetch = virtualFetch
  const wasm = env.backends?.onnx?.wasm
  if (wasm) {
    wasm.wasmPaths = wasmPaths ?? defaultWasmPaths()
    wasm.numThreads = 1
    wasm.proxy = false
  }
  if (typeof StyleTextToSpeech2Model?.from_pretrained !== 'function' ||
      typeof AutoTokenizer?.from_pretrained !== 'function') {
    throw new Error('kokoro_runtime_unsupported')
  }
  const dtype = detectDtype(model.files)
  const revision = String(model.version)
  const progressCallback = (event) => {
    if (event?.status === 'progress' && event.total) {
      onProgress?.({
        stage: 'downloading',
        modelId: model.id,
        file: event.file,
        loadedBytes: Number(event.loaded) || 0,
        totalBytes: Number(event.total) || 0,
        done: Number(event.loaded) >= Number(event.total)
      })
    }
  }
  const [ttsModel, tokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(model.id, {
      revision,
      dtype,
      device,
      progress_callback: progressCallback
    }),
    AutoTokenizer.from_pretrained(model.id, {
      revision,
      progress_callback: progressCallback
    })
  ])
  const phonemizeFn = await loadPhonemizer()
  const voiceCache = new Map()

  const loadVoice = async (voiceId) => {
    const id = voiceId || KOKORO_DEFAULT_VOICE
    if (voiceCache.has(id)) return voiceCache.get(id)
    const response = await virtualFetch(`${KOKORO_VIRTUAL_ORIGIN}${model.id}/${revision}/voices/${id}.bin`)
    if (!response.ok) throw new Error(`kokoro_voice_unavailable:${id}`)
    const bytes = await response.arrayBuffer()
    const data = new Float32Array(bytes)
    voiceCache.set(id, data)
    return data
  }

  const synthesize = async (text, { voice = KOKORO_DEFAULT_VOICE, speed = 1 } = {}) => {
    const value = String(text ?? '').trim()
    if (!value) throw new Error('kokoro_empty_text')
    const voiceId = voice || KOKORO_DEFAULT_VOICE
    const phonemes = await phonemizeForKokoro(value, voiceId, phonemizeFn)
    if (!phonemes) throw new Error('kokoro_empty_phonemes')
    const tokenized = tokenizer(phonemes, { truncation: true })
    const inputIds = tokenized?.input_ids
    if (!inputIds) throw new Error('kokoro_tokenize_failed')
    const dims = inputIds.dims ?? []
    const lastDim = Number(dims[dims.length - 1]) || 0
    const offset = 256 * Math.min(Math.max(lastDim - 2, 0), 509)
    const voiceData = await loadVoice(voiceId)
    const style = voiceData.slice(offset, offset + 256)
    if (style.length < 256) throw new Error(`kokoro_voice_style_invalid:${voiceId}`)
    const inputs = {
      input_ids: inputIds,
      style: new Tensor('float32', style, [1, 256]),
      speed: new Tensor('float32', [Number(speed) || 1], [1])
    }
    const output = await ttsModel(inputs)
    const waveform = output?.waveform ?? output
    const samples = waveform?.data instanceof Float32Array
      ? waveform.data
      : (waveform instanceof Float32Array ? waveform : new Float32Array(waveform?.data ?? []))
    if (samples.length === 0) throw new Error('kokoro_empty_audio')
    return {
      samples,
      sampleRate: Number(waveform?.sampling_rate) || KOKORO_SAMPLE_RATE
    }
  }

  return {
    modelId: model.id,
    dtype,
    synthesize,
    dispose: () => {
      voiceCache.clear()
      try { ttsModel?.dispose?.() } catch {}
      try { tokenizer?.dispose?.() } catch {}
    }
  }
}
