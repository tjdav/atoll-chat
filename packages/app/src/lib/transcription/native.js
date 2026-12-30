import {
  createModelCache,
  loadManifest,
  modelFileUrl
} from './model-loader.js'
import { decodeAudioToMono } from './inference.js'
import { startTranscribeProgress } from './progress.js'
import { isBadTranscript } from './quality-check.js'
import {
  findModelForLanguage,
  isTinyAsrModel,
  modelLanguages,
  tinyAsrModels
} from './models.js'

export const NATIVE_MODEL_ID = 'tinyasr-en-es-it-pt'
export const NATIVE_MODE = 'fast'

const nativeManifestCache = createModelCache({ name: 'stt-native-manifest' })
const downloadCallbacks = new Map()
const transcribeCallbacks = new Map()
let downloadListenerPromise = null
let transcribeListenerPromise = null

export function nativeModelEngine(model) {
  return isTinyAsrModel(model) ? 'tinyasr' : 'unknown'
}

export function nativeModelLanguages(model) {
  return modelLanguages(model)
}

export async function pluginSupportsTinyAsr(plugin) {
  if (!plugin || typeof plugin !== 'object') return false
  if (typeof plugin.capabilities !== 'function') return true
  const caps = await Promise.resolve().then(() => plugin.capabilities()).catch(() => null)
  return caps ? Boolean(caps.tinyasr) : true
}

export function getNativeWhisper() {
  const plugin = globalThis.window?.Capacitor?.Plugins?.Whisper
  if (!plugin || typeof plugin !== 'object') return null
  if (
    typeof plugin.transcribe !== 'function' ||
    typeof plugin.downloadModel !== 'function' ||
    typeof plugin.modelInfo !== 'function' ||
    typeof plugin.createTempAudio !== 'function' ||
    typeof plugin.writeTempAudio !== 'function' ||
    typeof plugin.deleteTempAudio !== 'function'
  ) return null
  return plugin
}

export function nativeManifestUrlFor(capabilities = null) {
  const base = capabilities?.native_stt_models_base_url
  if (!base) return '/models/native/manifest.json'
  try {
    const origin = globalThis.location?.href ?? 'http://localhost/'
    return new URL('/models/native/manifest.json', new URL(base, origin)).href
  } catch {
    return '/models/native/manifest.json'
  }
}

export function nativeBaseUrlFor(capabilities = null, manifestUrl = '/models/native/manifest.json') {
  if (capabilities?.native_stt_models_base_url) return capabilities.native_stt_models_base_url
  try {
    const origin = globalThis.location?.href ?? 'http://localhost/'
    return new URL('/models/native/v1/', new URL(manifestUrl, origin)).href
  } catch {
    return '/models/native/v1/'
  }
}

export async function loadNativeManifest({
  manifestUrl = '/models/native/manifest.json',
  fetchFn = globalThis.fetch,
  cacheStore = nativeManifestCache,
  signal
} = {}) {
  const manifest = await loadManifest({ manifestUrl, fetchFn, cacheStore, signal })
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.models)) {
    throw new Error('transcription_manifest_unavailable:invalid_native_manifest')
  }
  return manifest
}

export function findNativeModel(manifest, modelId = NATIVE_MODEL_ID) {
  const models = tinyAsrModels(manifest)
  const model = models.find((entry) => entry?.id === modelId) ?? models[0] ?? null
  if (!model) throw new Error(`transcription_model_unavailable:${modelId}`)
  if (!Array.isArray(model.files) || model.files.length === 0) {
    throw new Error(`transcription_model_empty:${model.id}`)
  }
  return model
}

async function modelFileInfo(plugin, model, file) {
  const info = await plugin.modelInfo({
    modelId: model.id,
    version: model.version,
    fileName: file.name
  }).catch(() => null)
  const sizeBytes = Number(info?.sizeBytes) || 0
  const expectedSize = Number(file.size_bytes) || 0
  const exists = Boolean(info?.exists) && (!expectedSize || sizeBytes === expectedSize)
  return {
    path: info?.path ?? '',
    exists,
    sizeBytes
  }
}

async function modelStatus(plugin, model) {
  const infos = []
  for (const file of model.files) {
    infos.push(await modelFileInfo(plugin, model, file))
  }
  return {
    downloaded: infos.every((info) => info.exists),
    infos
  }
}

export async function getNativeModelCatalog({
  manifest,
  plugin = getNativeWhisper(),
  mode = NATIVE_MODE
} = {}) {
  if (!plugin) return []
  const entries = []
  for (const model of tinyAsrModels(manifest)) {
    const files = Array.isArray(model.files) ? model.files : []
    if (files.length === 0) continue
    const status = await modelStatus(plugin, model)
    entries.push({
      id: model.id,
      version: model.version,
      sizeBytes: Number(model.size_bytes) || files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0),
      downloaded: status.downloaded,
      mode,
      variant: null
    })
  }
  return entries
}

function ensureDownloadListener(plugin) {
  if (downloadListenerPromise) return downloadListenerPromise
  if (typeof plugin.addListener !== 'function') {
    downloadListenerPromise = Promise.resolve()
    return downloadListenerPromise
  }
  downloadListenerPromise = Promise.resolve(plugin.addListener('whisperDownloadProgress', (event) => {
    const callback = downloadCallbacks.get(event?.requestId)
    if (callback) callback(event)
  })).catch(() => null)
  return downloadListenerPromise
}

function ensureTranscribeListener(plugin) {
  if (transcribeListenerPromise) return transcribeListenerPromise
  if (typeof plugin.addListener !== 'function') {
    transcribeListenerPromise = Promise.resolve()
    return transcribeListenerPromise
  }
  transcribeListenerPromise = Promise.resolve(plugin.addListener('whisperTranscribeProgress', (event) => {
    const callback = transcribeCallbacks.get(event?.requestId)
    if (callback) callback(String(event?.text ?? ''))
  })).catch(() => null)
  return transcribeListenerPromise
}

function requestIdFor() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  } catch {}
  return `tinyasr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export async function downloadNativeModel({
  manifest,
  model,
  baseUrl,
  plugin = getNativeWhisper(),
  signal,
  onProgress
} = {}) {
  if (!plugin) throw new Error('transcription_model_unavailable:native')
  await ensureDownloadListener(plugin)
  const files = Array.isArray(model?.files) ? model.files : []
  if (files.length === 0) throw new Error(`transcription_model_empty:${model?.id ?? 'unknown'}`)
  const totalBytes = files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0)
  let loadedBefore = 0
  onProgress?.({
    stage: 'downloading',
    kind: 'stt',
    modelId: model.id,
    mode: NATIVE_MODE,
    variant: null,
    file: files[0].name,
    loadedBytes: 0,
    totalBytes
  })
  for (const file of files) {
    if (signal?.aborted) throw new Error('transcription_aborted')
    const existing = await modelFileInfo(plugin, model, file)
    if (existing.exists) {
      loadedBefore += Number(file.size_bytes) || existing.sizeBytes || 0
      onProgress?.({
        stage: 'downloading',
        kind: 'stt',
        modelId: model.id,
        mode: NATIVE_MODE,
        variant: null,
        file: file.name,
        loadedBytes: loadedBefore,
        totalBytes,
        done: true
      })
      continue
    }
    const requestId = requestIdFor()
    const url = modelFileUrl(baseUrl, model, file)
    let abortHandler = null
    try {
      const result = await new Promise((resolve, reject) => {
        downloadCallbacks.set(requestId, (event) => {
          const loaded = loadedBefore + (Number(event.loadedBytes) || 0)
          onProgress?.({
            stage: 'downloading',
            kind: 'stt',
            modelId: model.id,
            mode: NATIVE_MODE,
            variant: null,
            file: file.name,
            loadedBytes: loaded,
            totalBytes,
            done: Boolean(event.done)
          })
        })
        abortHandler = () => {
          plugin.cancelDownload?.({ requestId }).catch?.(() => {})
        }
        signal?.addEventListener('abort', abortHandler, { once: true })
        plugin.downloadModel({
          url,
          modelId: model.id,
          version: model.version,
          fileName: file.name,
          sizeBytes: Number(file.size_bytes) || 0,
          sha256: file.sha256 || '',
          requestId
        }).then(resolve, reject)
      })
      loadedBefore += Number(file.size_bytes) || Number(result?.sizeBytes) || 0
      onProgress?.({
        stage: 'downloading',
        kind: 'stt',
        modelId: model.id,
        mode: NATIVE_MODE,
        variant: null,
        file: file.name,
        loadedBytes: loadedBefore,
        totalBytes,
        done: true
      })
    } catch (error) {
      if (signal?.aborted || String(error?.message ?? error).includes('transcription_aborted')) {
        throw new Error('transcription_aborted')
      }
      throw error
    } finally {
      if (abortHandler) signal?.removeEventListener('abort', abortHandler)
      downloadCallbacks.delete(requestId)
    }
  }
  return { model, totalBytes }
}

export async function ensureNativeModel({
  manifest,
  baseUrl,
  plugin = getNativeWhisper(),
  signal,
  onProgress,
  modelId = NATIVE_MODEL_ID,
  model: requestedModel = null
} = {}) {
  const model = requestedModel ?? findNativeModel(manifest, modelId)
  if (!plugin) throw new Error('transcription_model_unavailable:native')
  let status = await modelStatus(plugin, model)
  if (!status.downloaded) {
    await downloadNativeModel({ manifest, model, baseUrl, plugin, signal, onProgress })
    status = await modelStatus(plugin, model)
    if (!status.downloaded) throw new Error(`transcription_model_download_failed:${model.id}`)
  }
  const files = Array.isArray(model.files) ? model.files : []
  const filePaths = {}
  files.forEach((file, index) => {
    filePaths[file.name] = status.infos[index]?.path ?? ''
  })
  const pickFile = (predicate) => {
    const entry = files.find(predicate)
    return entry ? (filePaths[entry.name] || '') : ''
  }
  const modelFile = files.find((file) => /\.tzf$/i.test(file.name)) ?? files[0]
  return {
    model,
    file: modelFile,
    path: modelFile ? (filePaths[modelFile.name] || '') : '',
    filePaths,
    vadPath: pickFile((file) => /(^|\/)silero_vad\.onnx$/i.test(file.name)),
    lidPath: pickFile((file) => /(^|\/)tinylid\.bin$/i.test(file.name)),
    paraPath: pickFile((file) => /\.tpar$/i.test(file.name))
  }
}

function bytesToBase64(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunk))
  }
  return globalThis.btoa(binary)
}

async function writeTempPcm(plugin, samples) {
  const created = await plugin.createTempAudio({})
  const path = created?.path
  if (!path) throw new Error('transcription_audio_decode_failed')
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  const chunkSize = 96 * 1024
  let first = true
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize))
      await plugin.writeTempAudio({
        path,
        data: bytesToBase64(chunk),
        append: !first
      })
      first = false
    }
  } catch (error) {
    await plugin.deleteTempAudio?.({ path }).catch?.(() => {})
    if (error?.message?.startsWith?.('transcription_')) throw error
    throw new Error('transcription_audio_decode_failed')
  }
  if (bytes.length === 0) {
    await plugin.deleteTempAudio?.({ path }).catch?.(() => {})
    throw new Error('transcription_audio_decode_failed')
  }
  return path
}

export async function transcribeNative({
  audio,
  options = {},
  plugin = getNativeWhisper(),
  capabilities = null,
  fetchFn = globalThis.fetch,
  manifestUrl = null,
  manifest = null,
  cacheStore = nativeManifestCache,
  decodeAudio = decodeAudioToMono
} = {}) {
  if (!plugin) throw new Error('transcription_model_unavailable:native')
  const signal = options.signal
  const onProgress = options.onProgress
  const languageSetting = options.language ?? 'auto'
  const providedManifest = manifest ?? options.manifest
  const loadedManifest = providedManifest?.models
    ? providedManifest
    : await loadNativeManifest({
      manifestUrl: options.manifestUrl ?? manifestUrl ?? nativeManifestUrlFor(capabilities),
      fetchFn: options.fetchFn ?? fetchFn,
      cacheStore: options.cacheStore ?? cacheStore,
      signal
    })
  const baseUrl = nativeBaseUrlFor(capabilities, options.manifestUrl ?? manifestUrl ?? nativeManifestUrlFor(capabilities))
  const tinyModels = tinyAsrModels(loadedManifest)
  if (tinyModels.length === 0) throw new Error('transcription_model_unavailable:tinyasr')

  const auto = !languageSetting || languageSetting === 'auto'
  let resolvedLanguage = languageSetting
  let ensured = null
  let tempPath = ''
  let cancelled = false
  let abortHandler = null
  let progressTracker = null
  let requestId = ''

  const transcribeSignal = signal
  try {
    if (auto) {
      let lidSource = null
      for (const model of tinyModels) {
        const status = await modelStatus(plugin, model)
        if (status.downloaded) {
          lidSource = await ensureNativeModel({ manifest: loadedManifest, baseUrl, plugin, signal, onProgress, model })
          break
        }
      }
      if (!lidSource) {
        lidSource = await ensureNativeModel({ manifest: loadedManifest, baseUrl, plugin, signal, onProgress, model: tinyModels[0] })
      }
      if (signal?.aborted) throw new Error('transcription_aborted')

      const audioInfo = await decodeAudio(audio, { fetchFn: options.fetchFn ?? fetchFn })
      const samples = audioInfo?.samples instanceof Float32Array ? audioInfo.samples : new Float32Array(audioInfo?.samples ?? [])
      const audioDurationMs = options.durationMs ?? audioInfo?.durationMs ?? (samples.length / 16000) * 1000
      tempPath = await writeTempPcm(plugin, samples)
      const progressEvent = { kind: 'stt', modelId: lidSource.model.id, mode: NATIVE_MODE, variant: null }
      onProgress?.({ stage: 'detecting', ...progressEvent })
      const candidates = [...new Set(tinyModels.flatMap((model) => modelLanguages(model)))].join(',')
      let detected = ''
      try {
        const lidResult = await plugin.detectLanguage({
          path: tempPath,
          lidPath: lidSource.lidPath,
          vadPath: lidSource.vadPath,
          candidates,
          threads: options.threads
        })
        detected = String(lidResult?.language ?? '').toLowerCase()
      } catch {
        detected = ''
      }
      const match = detected ? findModelForLanguage(tinyModels, detected) : null
      const selected = match?.model ?? lidSource.model
      resolvedLanguage = match?.language ?? modelLanguages(selected)[0] ?? 'en'
      ensured = selected.id === lidSource.model.id
        ? lidSource
        : await ensureNativeModel({ manifest: loadedManifest, baseUrl, plugin, signal, onProgress, model: selected })
      if (signal?.aborted) throw new Error('transcription_aborted')

      abortHandler = () => {
        if (cancelled) return
        cancelled = true
        plugin.cancelTranscribe?.({}).catch?.(() => {})
      }
      transcribeSignal?.addEventListener('abort', abortHandler, { once: true })
      const finalProgress = { kind: 'stt', modelId: ensured.model.id, mode: NATIVE_MODE, variant: null }
      onProgress?.({ stage: 'loading', ...finalProgress })
      progressTracker = startTranscribeProgress({
        durationMs: audioDurationMs,
        baseEvent: finalProgress,
        onProgress
      })
      if (typeof options.onPartial === 'function') {
        await ensureTranscribeListener(plugin)
        requestId = requestIdFor()
        transcribeCallbacks.set(requestId, options.onPartial)
      }
      const result = await plugin.transcribe({
        path: tempPath,
        modelPath: ensured.path,
        engine: 'tinyasr',
        vadPath: ensured.vadPath,
        paraPath: ensured.paraPath,
        language: resolvedLanguage,
        threads: options.threads,
        beamSize: options.beamSize ?? 4,
        contextTitle: options.contextTitle ?? options.context?.title,
        contextDescription: options.contextDescription ?? options.context?.description,
        contextCaption: options.contextCaption ?? options.context?.caption,
        requestId
      })
      progressTracker.stop()
      progressTracker = null
      if (transcribeSignal?.aborted || cancelled) throw new Error('transcription_aborted')
      const text = String(result?.text ?? '').trim()
      const badQuality = isBadTranscript(text, audioDurationMs)
      return {
        text,
        mode: NATIVE_MODE,
        modelId: ensured.model.id,
        variant: null,
        language: result?.language || resolvedLanguage || languageSetting || 'auto',
        durationMs: audioDurationMs,
        badQuality,
        suggestedMode: null,
        transcribedAt: Date.now()
      }
    }

    const match = findModelForLanguage(tinyModels, languageSetting)
    if (!match) throw new Error(`transcription_model_unavailable:${languageSetting}`)
    resolvedLanguage = match.language
    ensured = await ensureNativeModel({ manifest: loadedManifest, baseUrl, plugin, signal, onProgress, model: match.model })
    if (signal?.aborted) throw new Error('transcription_aborted')
    const audioInfo = await decodeAudio(audio, { fetchFn: options.fetchFn ?? fetchFn })
    const samples = audioInfo?.samples instanceof Float32Array ? audioInfo.samples : new Float32Array(audioInfo?.samples ?? [])
    const audioDurationMs = options.durationMs ?? audioInfo?.durationMs ?? (samples.length / 16000) * 1000
    tempPath = await writeTempPcm(plugin, samples)
    abortHandler = () => {
      if (cancelled) return
      cancelled = true
      plugin.cancelTranscribe?.({}).catch?.(() => {})
    }
    transcribeSignal?.addEventListener('abort', abortHandler, { once: true })
    const progressEvent = { kind: 'stt', modelId: ensured.model.id, mode: NATIVE_MODE, variant: null }
    onProgress?.({ stage: 'loading', ...progressEvent })
    progressTracker = startTranscribeProgress({
      durationMs: audioDurationMs,
      baseEvent: progressEvent,
      onProgress
    })
    if (typeof options.onPartial === 'function') {
      await ensureTranscribeListener(plugin)
      requestId = requestIdFor()
      transcribeCallbacks.set(requestId, options.onPartial)
    }
    const result = await plugin.transcribe({
      path: tempPath,
      modelPath: ensured.path,
      engine: 'tinyasr',
      vadPath: ensured.vadPath,
      paraPath: ensured.paraPath,
      language: resolvedLanguage,
      threads: options.threads,
      beamSize: options.beamSize ?? 4,
      contextTitle: options.contextTitle ?? options.context?.title,
      contextDescription: options.contextDescription ?? options.context?.description,
      contextCaption: options.contextCaption ?? options.context?.caption,
      requestId
    })
    progressTracker.stop()
    progressTracker = null
    if (transcribeSignal?.aborted || cancelled) throw new Error('transcription_aborted')
    const text = String(result?.text ?? '').trim()
    const badQuality = isBadTranscript(text, audioDurationMs)
    return {
      text,
      mode: NATIVE_MODE,
      modelId: ensured.model.id,
      variant: null,
      language: result?.language || resolvedLanguage || languageSetting || 'auto',
      durationMs: audioDurationMs,
      badQuality,
      suggestedMode: null,
      transcribedAt: Date.now()
    }
  } catch (error) {
    const message = String(error?.message ?? error ?? '')
    if (ensured && (message.includes('transcription_model_load_failed') || message.includes('transcription_model_not_found'))) {
      await plugin.deleteModel?.({
        modelId: ensured.model.id,
        version: ensured.model.version
      }).catch?.(() => {})
    }
    if (transcribeSignal?.aborted || cancelled || message.includes('transcription_aborted')) {
      throw new Error('transcription_aborted')
    }
    throw error
  } finally {
    progressTracker?.stop()
    if (requestId) transcribeCallbacks.delete(requestId)
    if (abortHandler) transcribeSignal?.removeEventListener('abort', abortHandler)
    if (tempPath) await plugin.deleteTempAudio?.({ path: tempPath }).catch?.(() => {})
  }
}
