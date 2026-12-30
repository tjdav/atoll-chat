import {
  createModelCache,
  ensureModelEntry,
  loadManifest,
  modelFileUrl
} from './model-loader.js'
import {
  findModelForLanguage,
  modelLanguages,
  tinyAsrModels
} from './models.js'
import { isBadTranscript } from './quality-check.js'

const TARGET_SAMPLE_RATE = 16000
const TINYASR_WASM_URL = '/assets/tinyasr.wasm'
const STREAM_CHUNK_SAMPLES = 8000
const STREAM_EMIT_INTERVAL_MS = 80
const wasmPromises = new Map()
const modelCache = new Map()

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


function readCString(runtime, ptr) {
  if (!ptr) return ''
  const bytes = new Uint8Array(runtime.memory.buffer)
  let end = ptr
  while (end < bytes.length && bytes[end] !== 0) end += 1
  return new TextDecoder().decode(bytes.subarray(ptr, end))
}

function readError(runtime, ptr, len) {
  const bytes = new Uint8Array(runtime.memory.buffer, ptr, len)
  let end = 0
  while (end < bytes.length && bytes[end] !== 0) end += 1
  return new TextDecoder().decode(bytes.subarray(0, end))
}

function createRuntime(instance) {
  const exports = instance.exports
  if (!exports.memory) throw new Error('transcription_failed:wasm_memory')
  const runtime = {
    exports,
    memory: exports.memory,
    alloc(len) {
      const size = Math.max(1, Number(len) || 0)
      const ptr = exports.tinylid_alloc(size)
      if (!ptr) throw new Error('transcription_failed:wasm_alloc')
      return ptr
    },
    free(ptr, len) {
      if (ptr) exports.tinylid_dealloc(ptr, Math.max(1, Number(len) || 0))
    },
    writeBytes(bytes) {
      const len = bytes.byteLength ?? bytes.length
      const ptr = runtime.alloc(len)
      new Uint8Array(runtime.memory.buffer, ptr, len).set(bytes)
      return { ptr, len }
    },
    writeString(value) {
      const bytes = new TextEncoder().encode(`${value ?? ''}\0`)
      return runtime.writeBytes(bytes)
    },
    writeFloat32(samples) {
      const len = samples.length * 4
      const ptr = runtime.alloc(len)
      new Float32Array(runtime.memory.buffer, ptr, samples.length).set(samples)
      return { ptr, len }
    },
    readCString(ptr) {
      return readCString(runtime, ptr)
    },
    readError(ptr, len) {
      return readError(runtime, ptr, len)
    }
  }
  return runtime
}

async function loadTinyAsrWasm({ url = TINYASR_WASM_URL, fetchFn = globalThis.fetch } = {}) {
  const key = absoluteUrl(url)
  if (wasmPromises.has(key)) return wasmPromises.get(key)
  const promise = (async () => {
    const response = await fetchFn(url)
    if (!response.ok) throw new Error(`transcription_failed:wasm_http_${response.status}`)
    const bytes = await response.arrayBuffer()
    const result = await WebAssembly.instantiate(bytes, {})
    return createRuntime(result.instance)
  })().catch((error) => {
    wasmPromises.delete(key)
    throw error
  })
  wasmPromises.set(key, promise)
  return promise
}

function appendTinyAsrWords(text, words) {
  if (!Array.isArray(words)) return text
  let out = text
  for (const word of words) {
    const value = String(word?.text ?? '')
    if (!value) continue
    const join = Boolean(word?.join)
    if (out.length > 0 && !join) out += ' '
    out += value
  }
  return out
}

function applyTinyAsrEvents(eventsJson, state) {
  if (!eventsJson) return null
  let display = null
  try {
    const events = JSON.parse(eventsJson)
    if (!Array.isArray(events)) return null
    for (const event of events) {
      const type = String(event?.type ?? '')
      if (type === 'commit') {
        state.committed = appendTinyAsrWords(state.committed, event.words)
        display = state.committed.trim()
      } else if (type === 'replace') {
        state.committed = appendTinyAsrWords('', event.words)
        display = state.committed.trim()
      } else if (type === 'partial') {
        let combined = state.committed
        combined = appendTinyAsrWords(combined, event.open)
        combined = appendTinyAsrWords(combined, event.tail)
        display = combined.trim()
      }
    }
  } catch {}
  return display
}

async function readModelBytes({ manifest, model, baseUrl, cacheStore, fetchFn, signal, onProgress }) {
  const ensured = await ensureModelEntry({
    manifest,
    kind: 'stt',
    model,
    baseUrl,
    cacheStore,
    fetchFn,
    signal,
    onProgress,
    mode: 'fast',
    variant: null
  })
  const bytes = {}
  for (const { file, url } of ensured.files) {
    const response = await cacheStore.get(url)
    if (!response) throw new Error(`transcription_model_load_failed:missing:${file.name}`)
    bytes[file.name] = new Uint8Array(await response.arrayBuffer())
  }
  return bytes
}

function pickModelFile(model, bytes, pattern) {
  const files = Array.isArray(model?.files) ? model.files : []
  const entry = files.find((file) => pattern.test(String(file?.name ?? ''))) ?? null
  if (!entry) return null
  return bytes[entry.name] ?? null
}

function loadModelIntoRuntime(runtime, model, bytes) {
  const tzfEntry = (model.files ?? []).find((file) => /\.tzf$/i.test(file.name))
  const asr = tzfEntry ? bytes[tzfEntry.name] : null
  const vad = pickModelFile(model, bytes, /(^|\/)silero_vad\.onnx$/i)
  const para = pickModelFile(model, bytes, /\.tpar$/i)
  const lid = pickModelFile(model, bytes, /(^|\/)tinylid\.bin$/i)
  if (!asr || !vad) throw new Error('transcription_model_load_failed:missing_files')
  const errLen = 512
  const errPtr = runtime.alloc(errLen)
  const asrBuf = runtime.writeBytes(asr)
  const vadBuf = runtime.writeBytes(vad)
  let paraBuf = null
  let lidBuf = null
  try {
    const modelsPtr = runtime.exports.tinyasr_load(
      asrBuf.ptr, asrBuf.len,
      vadBuf.ptr, vadBuf.len,
      errPtr, errLen
    )
    if (!modelsPtr) {
      throw new Error(`transcription_model_load_failed:${runtime.readError(errPtr, errLen) || 'load'}`)
    }
    if (para) {
      paraBuf = runtime.writeBytes(para)
      runtime.exports.tinyasr_set_para(modelsPtr, paraBuf.ptr, paraBuf.len, errPtr, errLen)
    }
    let lidPtr = 0
    if (lid) {
      lidBuf = runtime.writeBytes(lid)
      lidPtr = runtime.exports.tinylid_load(lidBuf.ptr, lidBuf.len)
      if (lidPtr) runtime.exports.tinylid_set_vad(lidPtr, vadBuf.ptr, vadBuf.len)
    }
    return { modelsPtr, lidPtr }
  } finally {
    runtime.free(errPtr, errLen)
    runtime.free(asrBuf.ptr, asrBuf.len)
    runtime.free(vadBuf.ptr, vadBuf.len)
    if (paraBuf) runtime.free(paraBuf.ptr, paraBuf.len)
    if (lidBuf) runtime.free(lidBuf.ptr, lidBuf.len)
  }
}

function detectLanguage(runtime, entry, samples, candidates) {
  if (!entry?.lidPtr) return null
  const audio = runtime.writeFloat32(samples)
  const candidateBuf = candidates ? runtime.writeString(candidates) : null
  const langPtr = runtime.alloc(32)
  const probPtr = runtime.alloc(4)
  try {
    const rc = runtime.exports.tinylid_detect(
      entry.lidPtr,
      audio.ptr,
      samples.length,
      candidateBuf ? candidateBuf.ptr : 0,
      langPtr,
      32,
      probPtr
    )
    if (rc !== 1) return null
    const language = runtime.readCString(langPtr)
    const probability = new Float32Array(runtime.memory.buffer, probPtr, 1)[0]
    return { language, probability }
  } finally {
    runtime.free(audio.ptr, audio.len)
    if (candidateBuf) runtime.free(candidateBuf.ptr, candidateBuf.len)
    runtime.free(langPtr, 32)
    runtime.free(probPtr, 4)
  }
}

function streamTranscribe(runtime, entry, samples, {
  language,
  beamSize = 4,
  contextTitle = '',
  contextDescription = '',
  contextCaption = '',
  signal,
  onPartial
} = {}) {
  if (!samples.length) throw new Error('transcription_audio_decode_failed')
  const audio = runtime.writeFloat32(samples)
  const langBuf = runtime.writeString(language)
  const titleBuf = contextTitle ? runtime.writeString(contextTitle) : null
  const descBuf = contextDescription ? runtime.writeString(contextDescription) : null
  const captionBuf = contextCaption ? runtime.writeString(contextCaption) : null
  const errLen = 512
  const errPtr = runtime.alloc(errLen)
  let sessionPtr = 0
  try {
    sessionPtr = runtime.exports.tinyasr_session_new(
      entry.modelsPtr,
      langBuf.ptr,
      0,
      Math.max(1, Number(beamSize) || 4),
      0,
      errPtr,
      errLen
    )
    if (!sessionPtr) {
      throw new Error(`transcription_model_load_failed:${runtime.readError(errPtr, errLen) || 'session'}`)
    }
    if (titleBuf || descBuf || captionBuf) {
      runtime.exports.tinyasr_session_set_context(
        sessionPtr,
        titleBuf ? titleBuf.ptr : 0,
        descBuf ? descBuf.ptr : 0,
        captionBuf ? captionBuf.ptr : 0,
        0
      )
    }
    const state = { committed: '' }
    let lastEmitted = ''
    let lastEmitAt = 0
    const emit = (current, force = false) => {
      if (!current || current === lastEmitted) return
      const now = Date.now()
      if (!force && now - lastEmitAt < STREAM_EMIT_INTERVAL_MS) return
      lastEmitted = current
      lastEmitAt = now
      onPartial?.(current)
    }
    for (let offset = 0; offset < samples.length; offset += STREAM_CHUNK_SAMPLES) {
      if (signal?.aborted) throw new Error('transcription_aborted')
      const count = Math.min(STREAM_CHUNK_SAMPLES, samples.length - offset)
      const eventsPtr = runtime.exports.tinyasr_session_push(sessionPtr, audio.ptr + offset * 4, count)
      const eventsJson = eventsPtr ? runtime.readCString(eventsPtr) : ''
      const current = applyTinyAsrEvents(eventsJson, state)
      const lastChunk = offset + count >= samples.length
      if (current != null) emit(current, lastChunk)
    }
    if (signal?.aborted) throw new Error('transcription_aborted')
    const finalPtr = runtime.exports.tinyasr_session_finish(sessionPtr)
    const finalEvents = finalPtr ? runtime.readCString(finalPtr) : ''
    const finalDisplay = applyTinyAsrEvents(finalEvents, state)
    if (signal?.aborted) throw new Error('transcription_aborted')
    const finalText = state.committed.trim() || String(finalDisplay ?? '').trim()
    if (finalText && finalText !== lastEmitted) onPartial?.(finalText)
    return finalText
  } finally {
    if (sessionPtr) runtime.exports.tinyasr_session_free(sessionPtr)
    runtime.free(errPtr, errLen)
    runtime.free(audio.ptr, audio.len)
    runtime.free(langBuf.ptr, langBuf.len)
    if (titleBuf) runtime.free(titleBuf.ptr, titleBuf.len)
    if (descBuf) runtime.free(descBuf.ptr, descBuf.len)
    if (captionBuf) runtime.free(captionBuf.ptr, captionBuf.len)
  }
}

async function isModelCached({ manifest, model, baseUrl, cacheStore }) {
  const root = String(baseUrl || '/models/stt/v1/').replace(/\/+$/, '') + '/'
  const files = Array.isArray(model?.files) ? model.files : []
  for (const file of files) {
    if (!(await cacheStore.has(modelFileUrl(root, model, file)))) return false
  }
  return files.length > 0
}

export function disposePipelineCache(modelId = null) {
  for (const [key, entry] of [...modelCache.entries()]) {
    if (modelId != null && !key.includes(`:${modelId}:`)) continue
    try {
      if (entry.lidPtr) entry.runtime.exports.tinylid_free(entry.lidPtr)
      if (entry.modelsPtr) entry.runtime.exports.tinyasr_free(entry.modelsPtr)
    } catch {}
    modelCache.delete(key)
  }
}

export async function transcribeWithEngine({
  audio,
  language = 'auto',
  manifest = null,
  manifestUrl = '/models/manifest.json',
  cacheStore = createModelCache(),
  fetchFn = globalThis.fetch,
  signal,
  onProgress,
  onPartial,
  decodeAudio = decodeAudioToMono,
  beamSize = 4,
  contextTitle = '',
  contextDescription = '',
  contextCaption = '',
  wasmUrl = TINYASR_WASM_URL
} = {}) {
  const loadedManifest = manifest ?? await loadManifest({ manifestUrl, fetchFn, cacheStore, signal })
  const models = tinyAsrModels(loadedManifest)
  if (models.length === 0) throw new Error('transcription_model_unavailable:tinyasr')
  const baseUrl = loadedManifest?.stt?.base_url || '/models/stt/v1/'
  const languageSetting = language || 'auto'
  const auto = languageSetting === 'auto'

  let lidModel = null
  if (auto) {
    for (const model of models) {
      if (await isModelCached({ manifest: loadedManifest, model, baseUrl, cacheStore })) {
        lidModel = model
        break
      }
    }
    if (!lidModel) lidModel = models[0]
  }

  let selected = null
  let resolvedLanguage = languageSetting
  if (auto) {
    const audioInfo = await decodeAudio(audio, { fetchFn })
    const samples = audioInfo?.samples instanceof Float32Array ? audioInfo.samples : new Float32Array(audioInfo?.samples ?? [])
    const durationMs = audioInfo?.durationMs ?? (samples.length / TARGET_SAMPLE_RATE) * 1000
    const runtime = await loadTinyAsrWasm({ url: wasmUrl, fetchFn })
    const lidKey = `${baseUrl}:${lidModel.id}:${lidModel.version}`
    let lidBytes = null
    let lidEntry = modelCache.get(lidKey)
    if (!lidEntry) {
      lidBytes = await readModelBytes({
        manifest: loadedManifest,
        model: lidModel,
        baseUrl,
        cacheStore,
        fetchFn,
        signal,
        onProgress
      })
      const loaded = loadModelIntoRuntime(runtime, lidModel, lidBytes)
      lidEntry = { ...loaded, runtime, modelId: lidModel.id }
      modelCache.set(lidKey, lidEntry)
    }
    const candidates = [...new Set(models.flatMap((model) => modelLanguages(model)))].join(',')
    let detected = null
    try {
      detected = detectLanguage(runtime, lidEntry, samples, candidates)
    } catch {}
    const match = detected?.language ? findModelForLanguage(models, detected.language) : null
    selected = match?.model ?? lidModel
    resolvedLanguage = match?.language ?? modelLanguages(selected)[0] ?? 'en'
    const key = `${baseUrl}:${selected.id}:${selected.version}`
    let entry = modelCache.get(key)
    if (!entry) {
      const bytes = selected.id === lidModel.id && selected.version === lidModel.version && lidBytes
        ? lidBytes
        : await readModelBytes({
          manifest: loadedManifest,
          model: selected,
          baseUrl,
          cacheStore,
          fetchFn,
          signal,
          onProgress
        })
      const loaded = loadModelIntoRuntime(runtime, selected, bytes)
      entry = { ...loaded, runtime, modelId: selected.id }
      modelCache.set(key, entry)
    }
    if (signal?.aborted) throw new Error('transcription_aborted')
    onProgress?.({ stage: 'loading', kind: 'stt', modelId: selected.id, mode: 'fast', variant: null })
    const text = streamTranscribe(runtime, entry, samples, {
      language: resolvedLanguage,
      beamSize,
      contextTitle,
      contextDescription,
      contextCaption,
      signal,
      onPartial
    })
    const badQuality = isBadTranscript(text, durationMs)
    return {
      text,
      mode: 'fast',
      modelId: selected.id,
      variant: null,
      language: resolvedLanguage,
      durationMs,
      badQuality,
      suggestedMode: null,
      transcribedAt: Date.now()
    }
  }

  const match = findModelForLanguage(models, languageSetting)
  if (!match) throw new Error(`transcription_model_unavailable:${languageSetting}`)
  selected = match.model
  resolvedLanguage = match.language
  const audioInfo = await decodeAudio(audio, { fetchFn })
  const samples = audioInfo?.samples instanceof Float32Array ? audioInfo.samples : new Float32Array(audioInfo?.samples ?? [])
  const durationMs = audioInfo?.durationMs ?? (samples.length / TARGET_SAMPLE_RATE) * 1000
  const runtime = await loadTinyAsrWasm({ url: wasmUrl, fetchFn })
  const key = `${baseUrl}:${selected.id}:${selected.version}`
  let entry = modelCache.get(key)
  if (!entry) {
    const bytes = await readModelBytes({
      manifest: loadedManifest,
      model: selected,
      baseUrl,
      cacheStore,
      fetchFn,
      signal,
      onProgress
    })
    const loaded = loadModelIntoRuntime(runtime, selected, bytes)
    entry = { ...loaded, runtime, modelId: selected.id }
    modelCache.set(key, entry)
  }
  if (signal?.aborted) throw new Error('transcription_aborted')
  onProgress?.({ stage: 'loading', kind: 'stt', modelId: selected.id, mode: 'fast', variant: null })
  const text = streamTranscribe(runtime, entry, samples, {
    language: resolvedLanguage,
    beamSize,
    contextTitle,
    contextDescription,
    contextCaption,
    signal,
    onPartial
  })
  const badQuality = isBadTranscript(text, durationMs)
  return {
    text,
    mode: 'fast',
    modelId: selected.id,
    variant: null,
    language: resolvedLanguage,
    durationMs,
    badQuality,
    suggestedMode: null,
    transcribedAt: Date.now()
  }
}
