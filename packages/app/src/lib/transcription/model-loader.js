import { TRANSCRIPTION_MODE_ORDER, TRANSCRIPTION_MODES, modeForModelId, resolveModelForMode } from './models.js'

export const STT_CACHE_NAME = 'stt-models'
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

async function readResponseBytes(response, onChunk) {
  if (response?.body?.getReader) {
    const reader = response.body.getReader()
    const chunks = []
    let received = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      chunks.push(chunk)
      received += chunk.byteLength
      onChunk?.(chunk.byteLength)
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
  loadedBefore = 0,
  totalBytes = 0
} = {}) {
  const key = absoluteUrl(url)
  if (await cacheStore.has(key)) {
    onProgress?.({ stage: 'downloading', modelId, mode, file: file.name, loadedBytes: loadedBefore, totalBytes })
    return { skipped: true, bytes: 0 }
  }

  const response = await fetchFn(url, { signal })
  if (!response.ok) {
    throw new Error(`transcription_model_download_failed:${response.status}:${file.name}`)
  }

  let received = 0
  const bytes = await readResponseBytes(response, (chunkBytes) => {
    received += chunkBytes
    onProgress?.({
      stage: 'downloading',
      modelId,
      mode,
      file: file.name,
      loadedBytes: loadedBefore + received,
      totalBytes
    })
  })

  if (file.size_bytes != null && bytes.byteLength !== Number(file.size_bytes)) {
    throw new Error(`transcription_model_size_mismatch:${file.name}`)
  }

  const headers = new Headers(response.headers)
  headers.set('content-length', String(bytes.byteLength))
  if (!headers.get('content-type')) headers.set('content-type', 'application/octet-stream')
  await cacheStore.put(key, new Response(bytes, { status: 200, headers }))
  onProgress?.({
    stage: 'downloading',
    modelId,
    mode,
    file: file.name,
    loadedBytes: loadedBefore + bytes.byteLength,
    totalBytes
  })
  return { skipped: false, bytes: bytes.byteLength }
}

/**
 * Ensures every file of the selected mode's model is cached, reporting byte
 * progress while downloading missing files.
 */
export async function ensureModelFiles({
  manifest,
  mode = 'fast',
  manifestBaseUrl = null,
  cacheStore = createModelCache(),
  fetchFn = globalThis.fetch,
  signal,
  onProgress
} = {}) {
  const resolved = resolveModelForMode(manifest, mode)
  const baseUrl = (resolved.baseUrl || manifestBaseUrl || '/models/stt/v1/').replace(/\/+$/, '') + '/'
  const files = resolved.model.files.map((file) => ({
    file,
    url: modelFileUrl(baseUrl, resolved.model, file)
  }))
  const keys = new Set((await cacheStore.keys()).map(absoluteUrl))
  const missing = files.filter(({ url }) => !keys.has(absoluteUrl(url)))
  const totalBytes = missing.reduce((sum, { file }) => sum + (Number(file.size_bytes) || 0), 0)
  let loaded = 0

  onProgress?.({
    stage: 'downloading',
    modelId: resolved.model.id,
    mode: resolved.mode,
    loadedBytes: 0,
    totalBytes
  })

  for (const { file, url } of missing) {
    if (signal?.aborted) throw new Error('transcription_aborted')
    const result = await downloadModelFile({
      url,
      file,
      cacheStore,
      fetchFn,
      signal,
      onProgress,
      modelId: resolved.model.id,
      mode: resolved.mode,
      loadedBefore: loaded,
      totalBytes
    })
    loaded += result.bytes
  }

  onProgress?.({
    stage: 'downloading',
    modelId: resolved.model.id,
    mode: resolved.mode,
    loadedBytes: loaded,
    totalBytes,
    done: true
  })

  return {
    mode: resolved.mode,
    model: resolved.model,
    baseUrl,
    files
  }
}

export async function getDownloadedModels({
  manifest,
  cacheStore = createModelCache()
} = {}) {
  const keys = new Set((await cacheStore.keys()).map(absoluteUrl))
  const stt = manifest?.stt ?? manifest ?? {}
  const baseUrl = (stt.base_url || '/models/stt/v1/').replace(/\/+$/, '') + '/'
  const models = Array.isArray(stt.models) ? stt.models : []
  const downloaded = []
  for (const model of models) {
    const files = Array.isArray(model.files) ? model.files : []
    if (files.length === 0) continue
    const complete = files.every((file) => keys.has(absoluteUrl(modelFileUrl(baseUrl, model, file))))
    if (!complete) continue
    const mode = modeForModelId(model.id, manifest)
    downloaded.push({
      id: model.id,
      version: model.version,
      sizeBytes: Number(model.size_bytes) || files.reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0),
      mode,
      modes: mode ? [mode] : TRANSCRIPTION_MODE_ORDER.filter((key) => TRANSCRIPTION_MODES[key].id === model.id)
    })
  }
  return downloaded
}

export async function deleteModel(modelIdOrMode, {
  manifest,
  cacheStore = createModelCache()
} = {}) {
  const stt = manifest?.stt ?? manifest ?? {}
  const models = Array.isArray(stt.models) ? stt.models : []
  const baseUrl = (stt.base_url || '/models/stt/v1/').replace(/\/+$/, '') + '/'
  let model = models.find((entry) => entry.id === modelIdOrMode)
  if (!model && Object.prototype.hasOwnProperty.call(TRANSCRIPTION_MODES, modelIdOrMode)) {
    const modeId = TRANSCRIPTION_MODES[modelIdOrMode].id
    model = models.find((entry) => entry.id === modeId)
  }
  if (!model) return false
  for (const file of model.files ?? []) {
    await cacheStore.delete(modelFileUrl(baseUrl, model, file))
  }
  return true
}
