import {
  DEFAULT_MULTILINGUAL_MODEL,
  MULTILINGUAL_MODEL_ORDER,
  TRANSCRIPTION_MODE_ORDER,
  TRANSCRIPTION_MODES,
  modeForModelId,
  resolveModelForMode,
  variantForModelId
} from './models.js'

export const STT_CACHE_NAME = 'stt-models'
export const TTS_CACHE_NAME = 'tts-models'
export const MODEL_MANIFEST_URL = '/models/manifest.json'

const absoluteUrl = (url) => {
  try {
    const base = globalThis.location?.href ?? 'http://localhost/'
    return new URL(String(url), base).href
  } catch {
    return String(url)
  }
}

export const modelFileUrl = (baseUrl, model, file) => {
  const base = String(baseUrl || '/models/stt/v1/').replace(/\/+$/, '')
  return `${base}/${encodeURIComponent(model.id)}/${encodeURIComponent(model.version)}/${encodeURIComponent(file.name)}`
}

export const manifestSection = (manifest, kind = 'stt') => {
  if (manifest && typeof manifest === 'object' && manifest[kind] && typeof manifest[kind] === 'object') {
    return manifest[kind]
  }
  return manifest ?? {}
}

export const defaultBaseUrlForKind = (kind = 'stt') => (
  kind === 'tts' ? '/models/tts/v1/' : '/models/stt/v1/'
)

export const kindBaseUrl = (manifest, kind = 'stt', override = null) => {
  const section = manifestSection(manifest, kind)
  const base = override || section.base_url || defaultBaseUrlForKind(kind)
  return String(base).replace(/\/+$/, '') + '/'
}

export const findModelEntry = (manifest, kind, modelId) => {
  const section = manifestSection(manifest, kind)
  const models = Array.isArray(section.models) ? section.models : []
  return models.find((entry) => entry?.id === modelId) ?? null
}

/**
 * Cache API-backed model store with an in-memory fallback for environments
 * without Cache Storage (Node unit tests, restricted WebViews).
 */
export function createModelCache({
  caches = globalThis.caches,
  name = STT_CACHE_NAME
} = {}) {
  const memory = new Map()
  let cachePromise = null

  const openCache = () => {
    if (!caches?.open) return null
    cachePromise ??= caches.open(name).catch(() => null)
    return cachePromise
  }

  return {
    async has(key) {
      const cacheKey = absoluteUrl(key)
      const cache = await openCache()
      if (cache) return Boolean(await cache.match(cacheKey))
      return memory.has(cacheKey)
    },

    async get(key) {
      const cacheKey = absoluteUrl(key)
      const cache = await openCache()
      if (cache) {
        const response = await cache.match(cacheKey)
        return response ? response.clone() : null
      }
      const entry = memory.get(cacheKey)
      if (!entry) return null
      return new Response(entry.bytes.slice(), {
        status: 200,
        headers: entry.headers
      })
    },

    async put(key, response) {
      const cacheKey = absoluteUrl(key)
      const cache = await openCache()
      if (cache) {
        await cache.put(cacheKey, response)
        return
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      memory.set(cacheKey, {
        bytes,
        headers: Object.fromEntries(response.headers?.entries?.() ?? [])
      })
    },

    async delete(key) {
      const cacheKey = absoluteUrl(key)
      const cache = await openCache()
      if (cache) {
        await cache.delete(cacheKey)
        return true
      }
      return memory.delete(cacheKey)
    },

    async keys() {
      const cache = await openCache()
      if (cache) {
        const requests = await cache.keys()
        return requests.map((request) => request.url)
      }
      return [...memory.keys()]
    }
  }
}

/** Fetches the model manifest, falling back to the cached copy offline. */
export async function loadManifest({
  manifestUrl = MODEL_MANIFEST_URL,
  fetchFn = globalThis.fetch,
  cacheStore = createModelCache(),
  signal
} = {}) {
  const key = absoluteUrl(manifestUrl)
  try {
    const response = await fetchFn(manifestUrl, { signal })
    if (!response.ok) throw new Error(`manifest_http_${response.status}`)
    const text = await response.text()
    const parsed = JSON.parse(text)
    await cacheStore.put(key, new Response(text, {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })).catch(() => {})
    return parsed
  } catch (error) {
    const cached = await cacheStore.get(key).catch(() => null)
    if (cached) {
      try {
        return await cached.json()
      } catch {}
    }
    throw new Error(`transcription_manifest_unavailable:${error?.message ?? 'network'}`)
  }
}

const PROGRESS_INTERVAL_MS = 100
const YIELD_INTERVAL_MS = 50
const yieldToMain = () => new Promise((resolve) => setTimeout(resolve, 0))

async function readResponseBytes(response, onChunk, expectedBytes = 0) {
  const expected = Number(expectedBytes) || 0
  if (response?.body?.getReader) {
    const reader = response.body.getReader()
    let lastYield = Date.now()
    const maybeYield = async () => {
      const now = Date.now()
      if (now - lastYield < YIELD_INTERVAL_MS) return
      lastYield = now
      await yieldToMain()
    }
    if (expected > 0) {
      // Large ONNX files: write directly into one preallocated buffer so the
      // phone/webview does not need a second full-size copy while downloading.
      let bytes = new Uint8Array(expected)
      let received = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
        if (received + chunk.byteLength > bytes.byteLength) {
          let nextLength = bytes.byteLength
          while (nextLength < received + chunk.byteLength) nextLength *= 2
          const grown = new Uint8Array(nextLength)
          grown.set(bytes.subarray(0, received))
          bytes = grown
        }
        bytes.set(chunk, received)
        received += chunk.byteLength
        onChunk?.(chunk.byteLength)
        await maybeYield()
      }
      return received === bytes.byteLength ? bytes : bytes.subarray(0, received)
    }
    const chunks = []
    let received = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      chunks.push(chunk)
      received += chunk.byteLength
      onChunk?.(chunk.byteLength)
      await maybeYield()
    }
    const bytes = new Uint8Array(received)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  onChunk?.(bytes.byteLength)
  return bytes
}

export async function downloadModelFile({
  url,
  file,
  cacheStore,
  fetchFn = globalThis.fetch,
  signal,
  onProgress,
  modelId,
  mode,
  variant = null,
  kind = 'stt',
  loadedBefore = 0,
  totalBytes = 0
} = {}) {
  const key = absoluteUrl(url)
  if (await cacheStore.has(key)) {
    return { skipped: true, bytes: 0 }
  }

  const response = await fetchFn(url, { signal })
  if (!response.ok) {
    throw new Error(`transcription_model_download_failed:${response.status}:${file.name}`)
  }

  let received = 0
  let lastProgressAt = Date.now()
  const emitProgress = (loadedBytes, force = false) => {
    const now = Date.now()
    if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return
    lastProgressAt = now
    onProgress?.({
      stage: 'downloading',
      kind,
      modelId,
      mode,
      variant,
      file: file.name,
      loadedBytes,
      totalBytes
    })
  }
  const bytes = await readResponseBytes(response, (chunkBytes) => {
    received += chunkBytes
    emitProgress(loadedBefore + received)
  }, Number(file.size_bytes) || 0)

  if (file.size_bytes != null && bytes.byteLength !== Number(file.size_bytes)) {
    throw new Error(`transcription_model_size_mismatch:${file.name}`)
  }

  // Paint the completed download before writing a large model file into
  // Cache Storage, which can take another moment on slow devices.
  emitProgress(loadedBefore + bytes.byteLength, true)
  const headers = new Headers(response.headers)
  headers.set('content-length', String(bytes.byteLength))
  if (!headers.get('content-type')) headers.set('content-type', 'application/octet-stream')
  await cacheStore.put(key, new Response(bytes, { status: 200, headers }))
  return { skipped: false, bytes: bytes.byteLength }
}

/**
 * Ensures every file of a resolved manifest model entry is cached, reporting
 * byte progress while downloading missing files.
 */
export async function ensureModelEntry({
  manifest,
  kind = 'stt',
  model,
  baseUrl = null,
  cacheStore = createModelCache(),
  fetchFn = globalThis.fetch,
  signal,
  onProgress,
  mode = null,
  variant = null
}) {
  if (!model || !Array.isArray(model.files) || model.files.length === 0) {
    throw new Error(`transcription_model_empty:${model?.id ?? 'unknown'}`)
  }
  const root = kindBaseUrl(manifest, kind, baseUrl)
  const files = model.files.map((file) => ({
    file,
    url: modelFileUrl(root, model, file)
  }))
  const keys = new Set((await cacheStore.keys()).map(absoluteUrl))
  const missing = files.filter(({ url }) => !keys.has(absoluteUrl(url)))
  const totalBytes = missing.reduce((sum, { file }) => sum + (Number(file.size_bytes) || 0), 0)
  let loaded = 0

  if (missing.length > 0) {
    onProgress?.({
      stage: 'downloading',
      kind,
      modelId: model.id,
      mode,
      variant,
      loadedBytes: 0,
      totalBytes
    })
  }

  for (const { file, url } of missing) {
    if (signal?.aborted) throw new Error('transcription_aborted')
    const result = await downloadModelFile({
      url,
      file,
      cacheStore,
      fetchFn,
      signal,
      onProgress,
      modelId: model.id,
      mode,
      variant,
      kind,
      loadedBefore: loaded,
      totalBytes
    })
    loaded += result.bytes
  }

  if (missing.length > 0) {
    onProgress?.({
      stage: 'downloading',
      kind,
      modelId: model.id,
      mode,
      variant,
      loadedBytes: loaded,
      totalBytes,
      done: true
    })
  }

  return {
    mode,
    variant,
    model,
    baseUrl: root,
    files
  }
}

/**
 * Ensures every file of the selected mode's model is cached, reporting byte
 * progress while downloading missing files.
 */
export async function ensureModelFiles({
  manifest,
  mode = 'fast',
  variant = DEFAULT_MULTILINGUAL_MODEL,
  manifestBaseUrl = null,
  cacheStore = createModelCache(),
  fetchFn = globalThis.fetch,
  signal,
  onProgress
} = {}) {
  const resolved = resolveModelForMode(manifest, mode, variant)
  const baseUrl = resolved.baseUrl || manifestBaseUrl || '/models/stt/v1/'
  return ensureModelEntry({
    manifest,
    kind: 'stt',
    model: resolved.model,
    baseUrl,
    cacheStore,
    fetchFn,
    signal,
    onProgress,
    mode: resolved.mode,
    variant: variantForModelId(resolved.model.id)
  })
}

/** Ensures a specific model entry (by id) of any manifest kind is cached. */
export async function ensureModelById({
  manifest,
  kind = 'stt',
  modelId,
  baseUrl = null,
  cacheStore = createModelCache(),
  fetchFn = globalThis.fetch,
  signal,
  onProgress
} = {}) {
  const model = findModelEntry(manifest, kind, modelId)
  if (!model) {
    const error = new Error(`model_unavailable:${kind}:${modelId}`)
    error.code = 'model_unavailable'
    throw error
  }
  return ensureModelEntry({
    manifest,
    kind,
    model,
    baseUrl: kindBaseUrl(manifest, kind, baseUrl),
    cacheStore,
    fetchFn,
    signal,
    onProgress,
    mode: kind === 'stt' ? modeForModelId(modelId, manifest) : null,
    variant: kind === 'stt' ? variantForModelId(modelId) : null
  })
}

const missingFilesForModel = async (manifest, kind, model, baseUrl, cacheStore) => {
  const root = kindBaseUrl(manifest, kind, baseUrl)
  const keys = new Set((await cacheStore.keys()).map(absoluteUrl))
  return (model.files ?? []).filter((file) => !keys.has(absoluteUrl(modelFileUrl(root, model, file))))
}

export async function getDownloadedKindModels({
  manifest,
  kind = 'stt',
  baseUrl = null,
  cacheStore = createModelCache()
} = {}) {
  const section = manifestSection(manifest, kind)
  const models = Array.isArray(section.models) ? section.models : []
  const downloaded = []
  for (const model of models) {
    const files = Array.isArray(model.files) ? model.files : []
    if (files.length === 0) continue
    const missing = await missingFilesForModel(manifest, kind, model, baseUrl, cacheStore)
    if (missing.length > 0) continue
    downloaded.push({
      id: model.id,
      version: model.version,
      sizeBytes: Number(model.size_bytes) || files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0),
      files
    })
  }
  return downloaded
}

/** Available manifest models for a kind with local cache status. */
export async function getModelCatalog({
  manifest,
  kind = 'stt',
  baseUrl = null,
  cacheStore = createModelCache()
} = {}) {
  const section = manifestSection(manifest, kind)
  const models = Array.isArray(section.models) ? section.models : []
  const entries = []
  for (const model of models) {
    const files = Array.isArray(model.files) ? model.files : []
    if (files.length === 0) continue
    const missing = await missingFilesForModel(manifest, kind, model, baseUrl, cacheStore)
    entries.push({
      id: model.id,
      version: model.version,
      sizeBytes: Number(model.size_bytes) || files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0),
      downloaded: missing.length === 0,
      mode: kind === 'stt' ? modeForModelId(model.id, manifest) : null,
      variant: kind === 'stt' ? variantForModelId(model.id) : null
    })
  }
  return entries
}

export async function getDownloadedModels({
  manifest,
  cacheStore = createModelCache()
} = {}) {
  const downloaded = await getDownloadedKindModels({ manifest, kind: 'stt', cacheStore })
  return downloaded.map((model) => {
    const mode = modeForModelId(model.id, manifest)
    return {
      id: model.id,
      version: model.version,
      sizeBytes: model.sizeBytes,
      mode,
      variant: variantForModelId(model.id),
      modes: mode ? [mode] : TRANSCRIPTION_MODE_ORDER.filter((key) => TRANSCRIPTION_MODES[key].id === model.id)
    }
  })
}

export async function deleteKindModel(modelId, {
  manifest,
  kind = 'tts',
  baseUrl = null,
  cacheStore = createModelCache()
} = {}) {
  const model = findModelEntry(manifest, kind, modelId)
  if (!model) return false
  const root = kindBaseUrl(manifest, kind, baseUrl)
  for (const file of model.files ?? []) {
    await cacheStore.delete(modelFileUrl(root, model, file))
  }
  return true
}

export async function deleteModel(modelIdOrMode, {
  manifest,
  cacheStore = createModelCache(),
  variant = DEFAULT_MULTILINGUAL_MODEL
} = {}) {
  const stt = manifestSection(manifest, 'stt')
  const models = Array.isArray(stt.models) ? stt.models : []
  const baseUrl = kindBaseUrl(manifest, 'stt')
  let model = models.find((entry) => entry?.id === modelIdOrMode)
  if (!model && Object.prototype.hasOwnProperty.call(TRANSCRIPTION_MODES, modelIdOrMode)) {
    const modeId = modelIdOrMode === 'multilingual'
      ? TRANSCRIPTION_MODES.multilingual.variants[
        Object.prototype.hasOwnProperty.call(TRANSCRIPTION_MODES.multilingual.variants, variant)
          ? variant
          : DEFAULT_MULTILINGUAL_MODEL
      ].id
      : TRANSCRIPTION_MODES[modelIdOrMode].id
    model = models.find((entry) => entry?.id === modeId)
  }
  if (!model) return false
  for (const file of model.files ?? []) {
    await cacheStore.delete(modelFileUrl(baseUrl, model, file))
  }
  return true
}

export function modelLabelKeyFor(mode, variant = null) {
  if (mode === 'multilingual') {
    const resolvedVariant = variant && Object.prototype.hasOwnProperty.call(TRANSCRIPTION_MODES.multilingual.variants, variant)
      ? variant
      : DEFAULT_MULTILINGUAL_MODEL
    return TRANSCRIPTION_MODES.multilingual.variants[resolvedVariant].labelKey
  }
  return TRANSCRIPTION_MODES[mode]?.labelKey ?? 'settings.transcriptionModeFast'
}

export function isKnownMultilingualVariant(variant) {
  return MULTILINGUAL_MODEL_ORDER.includes(variant)
}
