import {
  createModelCache,
  downloadModelFile,
  ensureModelFiles,
  loadManifest,
  modelFileUrl
} from './model-loader.js'
import {
  DEFAULT_MULTILINGUAL_MODEL,
  alternateMode,
  normalizeMode,
  normalizeMultilingualModel,
  resolveModelForMode,
  variantForModelId
} from './models.js'
import { isBadTranscript } from './quality-check.js'

const VIRTUAL_ORIGIN = 'https://atoll-stt.invalid/'
const TARGET_SAMPLE_RATE = 16000
const pipelineCache = new Map()

const absoluteUrl = (url) => {
  try {
    return new URL(String(url), globalThis.location?.href ?? 'http://localhost/').href
  } catch {
    return String(url)
  }
}

const stripDtypeSuffix = (name) => String(name)
  .replace(/^onnx[/_]+/i, '')
  .replace(/_(quantized|fp32|fp16|q8f16|q4f16|q4|q2f16|q2|q1f16|q1|int8|uint8)\.onnx$/i, '.onnx')
  .toLowerCase()

/**
 * Finds the manifest file matching a transformers.js request path. Manifest
 * filenames are flat; subfolders are encoded with `__` (e.g.
 * `onnx__encoder_model.onnx`) and dtype suffixes are optional.
 */
export function matchModelFile(files, requestedPath) {
  const requested = String(requestedPath).replace(/^\/+/, '')
  const basename = requested.split('/').filter(Boolean).pop() ?? requested
  const candidates = new Set([
    requested,
    requested.replace(/\//g, '__'),
    basename,
    `onnx__${basename}`
  ])
  const exact = files.find((file) => candidates.has(file.name))
  if (exact) return exact
  const normalized = stripDtypeSuffix(requested)
  return files.find((file) => stripDtypeSuffix(file.name) === normalized) ?? null
}

export function detectDtype(files = []) {
  const names = files.map((file) => String(file?.name ?? '')).join(' ')
  if (/_q8f16\.onnx/i.test(names)) return 'q8f16'
  if (/_q4f16\.onnx/i.test(names)) return 'q4f16'
  if (/_q2f16\.onnx/i.test(names)) return 'q2f16'
  if (/_q4\.onnx/i.test(names)) return 'q4'
  if (/_fp16\.onnx/i.test(names)) return 'fp16'
  if (/_quantized\.onnx/i.test(names)) return 'q8'
  if (/_int8\.onnx/i.test(names)) return 'int8'
  if (/_uint8\.onnx/i.test(names)) return 'uint8'
  return 'fp32'
}

function concatAudio(chunks, totalLength) {
  const out = new Float32Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function resampleLinear(samples, fromRate, toRate) {
  if (fromRate === toRate || samples.length === 0) return samples
  const ratio = fromRate / toRate
  const length = Math.max(1, Math.round(samples.length / ratio))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    const position = i * ratio
    const index = Math.floor(position)
    const fraction = position - index
    const a = samples[index] ?? 0
    const b = samples[Math.min(index + 1, samples.length - 1)] ?? a
    out[i] = a + (b - a) * fraction
  }
  return out
}

function createDecodeContext(targetRate) {
  const candidates = [
    globalThis.AudioContext,
    globalThis.webkitAudioContext,
    globalThis.OfflineAudioContext
  ].filter((Ctor) => typeof Ctor === 'function')
  if (candidates.length === 0) {
    throw new Error('transcription_audio_decode_unavailable')
  }
  for (const Ctor of candidates) {
    try {
      return new Ctor({ sampleRate: targetRate })
    } catch {}
    try {
      return new Ctor(1, 1, targetRate)
    } catch {}
    try {
      return new Ctor()
    } catch {}
  }
  throw new Error('transcription_audio_decode_unavailable')
}

function decodeAudioBuffer(context, buffer) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error instanceof Error ? error : new Error(`transcription_audio_decode_failed:${String(error ?? 'unknown')}`))
    }
    let result
    try {
      result = context.decodeAudioData(buffer, finish, fail)
    } catch (error) {
      fail(error)
      return
    }
    if (result && typeof result.then === 'function') {
      result.then(finish, fail)
    } else if (result !== undefined) {
      finish(result)
    }
  })
}

/**
 * Decodes an audio URL/blob/ArrayBuffer into 16 kHz mono Float32 samples.
 * Tests can inject `decodeAudio` or pass an already decoded Float32Array.
 */
export async function decodeAudioToMono(audio, {
  fetchFn = globalThis.fetch,
  targetRate = TARGET_SAMPLE_RATE,
  decodeAudio = null
} = {}) {
  if (audio instanceof Float32Array) {
    return { samples: audio, durationMs: (audio.length / targetRate) * 1000 }
  }
  if (typeof decodeAudio === 'function') {
    const result = await decodeAudio(audio)
    if (result instanceof Float32Array) {
      return { samples: result, durationMs: (result.length / targetRate) * 1000 }
    }
    return result
  }

  let buffer
  if (typeof audio === 'string' || audio instanceof URL) {
    let response
    try {
      response = await fetchFn(audio)
    } catch (error) {
      throw new Error(`transcription_audio_load_failed:${error?.message ?? 'network'}`)
    }
    if (!response.ok) throw new Error(`transcription_audio_load_failed:${response.status}`)
    buffer = await response.arrayBuffer()
  } else if (audio instanceof ArrayBuffer) {
    buffer = audio
  } else if (ArrayBuffer.isView(audio)) {
    buffer = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength)
  } else if (typeof audio?.arrayBuffer === 'function') {
    buffer = await audio.arrayBuffer()
  } else {
    throw new Error('transcription_audio_unsupported')
  }

  const context = createDecodeContext(targetRate)
  try {
    const decoded = await decodeAudioBuffer(context, buffer.slice(0))
    let samples
    if (decoded.numberOfChannels > 1) {
      const left = decoded.getChannelData(0)
      const right = decoded.getChannelData(1)
      const factor = Math.SQRT2
      samples = new Float32Array(decoded.length)
      for (let i = 0; i < decoded.length; i += 1) {
        samples[i] = (factor * (left[i] + right[i])) / 2
      }
    } else {
      samples = new Float32Array(decoded.getChannelData(0))
    }
    const rate = decoded.sampleRate || targetRate
    samples = resampleLinear(samples, rate, targetRate)
    return { samples, durationMs: (samples.length / targetRate) * 1000 }
  } finally {
    await context.close?.().catch?.(() => {})
  }
}

/**
 * Serves transformers.js model files from the local model cache while
 * keeping downloads on the Atoll model manifest endpoints.
 */
export function createVirtualFetch({
  manifest,
  cacheStore,
  fetchFn = globalThis.fetch,
  baseUrl = null,
  signal,
  onProgress
}) {
  const stt = manifest?.stt ?? manifest ?? {}
  const manifestBase = (baseUrl || stt.base_url || '/models/stt/v1/').replace(/\/+$/, '') + '/'
  return async (input, init = {}) => {
    const url = new URL(String(input), VIRTUAL_ORIGIN)
    if (url.hostname !== 'atoll-stt.invalid') {
      return fetchFn(input, init)
    }
    const segments = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
    const modelId = segments[0]
    const requestedPath = segments.slice(2).join('/')
    const model = (stt.models ?? []).find((entry) => entry.id === modelId)
    if (!model) return new Response('Not found', { status: 404 })
    const file = matchModelFile(model.files ?? [], requestedPath)
    if (!file) return new Response('Not found', { status: 404 })
    const fileUrl = modelFileUrl(manifestBase, model, file)
    const key = absoluteUrl(fileUrl)
    let cached = await cacheStore.get(key)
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
          mode: null
        })
        cached = await cacheStore.get(key)
      } catch {
        cached = null
      }
    }
    if (!cached) return new Response('Not found', { status: 404 })
    const headers = new Headers(cached.headers)
    headers.set('content-length', String(file.size_bytes ?? headers.get('content-length') ?? 0))
    if (!headers.get('content-type')) headers.set('content-type', 'application/octet-stream')
    // Stream directly from the cache response instead of copying the whole
    // ONNX file again in JS memory before handing it to the WebAssembly runtime.
    return new Response(cached.body, { status: 200, headers })
  }
}

async function defaultLoadTransformers() {
  return import('@huggingface/transformers')
}

function defaultWasmPaths() {
  return {
    mjs: '/assets/ort/ort-wasm-simd-threaded.asyncify.mjs',
    wasm: '/assets/ort/ort-wasm-simd-threaded.asyncify.wasm'
  }
}

async function preferredDevice(dtype = null) {
  // Quantized Whisper models are only reliable on the WASM backend in mobile
  // WebViews; WebGPU is reserved for fp16/q4f16 models on adapters that expose
  // shader-f16.
  if (dtype !== 'fp16' && dtype !== 'q4f16') return 'wasm'
  const gpu = globalThis.navigator?.gpu
  if (!gpu || typeof gpu.requestAdapter !== 'function') return 'wasm'
  try {
    const adapter = await gpu.requestAdapter()
    if (!adapter) return 'wasm'
    if (typeof adapter.features?.has === 'function' && !adapter.features.has('shader-f16')) {
      return 'wasm'
    }
    return 'webgpu'
  } catch {
    return 'wasm'
  }
}

async function createTranscriber({
  env,
  pipeline,
  manifest,
  model,
  mode,
  baseUrl,
  cacheStore,
  fetchFn,
  signal,
  onProgress,
  wasmPaths,
  device = null
}) {
  env.allowLocalModels = false
  env.allowRemoteModels = true
  env.useBrowserCache = false
  env.useFSCache = false
  env.useWasmCache = false
  env.remoteHost = VIRTUAL_ORIGIN
  env.remotePathTemplate = '{model}/{revision}'
  env.fetch = createVirtualFetch({
    manifest,
    cacheStore,
    fetchFn,
    baseUrl,
    signal,
    onProgress
  })
  const wasm = env.backends?.onnx?.wasm
  if (wasm) {
    wasm.wasmPaths = wasmPaths ?? defaultWasmPaths()
    wasm.numThreads = 1
    wasm.proxy = false
  }
  const dtype = detectDtype(model.files)
  const resolvedDevice = device || await preferredDevice(dtype)
  const key = `${baseUrl}:${model.id}:${model.version}:${dtype}:${resolvedDevice}`
  if (pipelineCache.has(key)) return pipelineCache.get(key)

  onProgress?.({ stage: 'loading', modelId: model.id, mode })
  const progressCallback = (event) => {
    if (event?.status === 'progress' && event.total) {
      onProgress?.({
        stage: 'downloading',
        modelId: model.id,
        mode,
        file: event.file,
        loadedBytes: Number(event.loaded) || 0,
        totalBytes: Number(event.total) || 0,
        done: Number(event.loaded) >= Number(event.total)
      })
    }
  }
  const create = (targetDevice) => pipeline('automatic-speech-recognition', model.id, {
    revision: String(model.version),
    dtype,
    device: targetDevice,
    progress_callback: progressCallback
  })
  let transcriber
  let usedDevice = resolvedDevice
  try {
    transcriber = await create(resolvedDevice)
  } catch (error) {
    if (resolvedDevice === 'wasm') throw error
    usedDevice = 'wasm'
    transcriber = await create('wasm')
  }
  const cacheKey = `${baseUrl}:${model.id}:${model.version}:${dtype}:${usedDevice}`
  const existing = pipelineCache.get(cacheKey)
  if (existing) return existing
  pipelineCache.set(cacheKey, transcriber)
  return transcriber
}

export function disposePipelineCache(modelId = null) {
  if (modelId == null) {
    pipelineCache.clear()
    return
  }
  for (const key of [...pipelineCache.keys()]) {
    if (key.includes(`:${modelId}:`)) pipelineCache.delete(key)
  }
}

export async function transcribeWithEngine({
  audio,
  mode = 'fast',
  variant = DEFAULT_MULTILINGUAL_MODEL,
  language = 'auto',
  durationMs = null,
  manifest = null,
  manifestUrl = '/models/manifest.json',
  cacheStore = createModelCache(),
  fetchFn = globalThis.fetch,
  signal,
  onProgress,
  loadTransformers = defaultLoadTransformers,
  decodeAudio = decodeAudioToMono,
  wasmPaths = null,
  device = null
} = {}) {
  const resolvedMode = normalizeMode(mode)
  const resolvedVariant = normalizeMultilingualModel(variant)
  const loadedManifest = manifest ?? await loadManifest({ manifestUrl, fetchFn, cacheStore, signal })
  const resolved = resolveModelForMode(loadedManifest, resolvedMode, resolvedVariant)
  const baseUrl = (resolved.baseUrl || '/models/stt/v1/').replace(/\/+$/, '') + '/'

  onProgress?.({
    stage: 'downloading',
    modelId: resolved.model.id,
    mode: resolvedMode,
    variant: variantForModelId(resolved.model.id),
    loadedBytes: 0,
    totalBytes: resolved.model.files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0)
  })

  const audioInfo = await decodeAudio(audio, { fetchFn })
  const samples = audioInfo?.samples instanceof Float32Array ? audioInfo.samples : new Float32Array(audioInfo?.samples ?? [])
  const audioDurationMs = durationMs ?? audioInfo?.durationMs ?? (samples.length / TARGET_SAMPLE_RATE) * 1000

  await ensureModelFiles({
    manifest: loadedManifest,
    mode: resolvedMode,
    variant: resolvedVariant,
    baseUrl,
    cacheStore,
    fetchFn,
    signal,
    onProgress
  })

  const transformers = await loadTransformers()
  const transcriber = await createTranscriber({
    env: transformers.env,
    pipeline: transformers.pipeline,
    manifest: loadedManifest,
    model: resolved.model,
    mode: resolvedMode,
    baseUrl,
    cacheStore,
    fetchFn,
    signal,
    onProgress,
    wasmPaths,
    device
  })

  onProgress?.({ stage: 'transcribing', modelId: resolved.model.id, mode: resolvedMode })
  const options = { task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 }
  if (language && language !== 'auto') options.language = language
  const output = await transcriber(samples, options)
  const rawText = Array.isArray(output) ? output[0]?.text : output?.text
  const text = String(rawText ?? '').trim()
  const badQuality = isBadTranscript(text, audioDurationMs)
  return {
    text,
    mode: resolvedMode,
    modelId: resolved.model.id,
    variant: resolvedMode === 'multilingual' ? variantForModelId(resolved.model.id) : null,
    language: language || 'auto',
    durationMs: audioDurationMs,
    badQuality,
    suggestedMode: badQuality ? alternateMode(resolvedMode) : null,
    transcribedAt: Date.now()
  }
}
