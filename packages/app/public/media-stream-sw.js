/**
 * Service-worker side of encrypted video range streaming.
 *
 * Decrypted chunks live only in the worker's memory for the lifetime of a
 * viewer stream. Nothing here writes plaintext to Cache Storage or IndexedDB.
 */
import { readSessionToken } from './secure-storage-swi.js'

const CHUNK_SIZE = 16384
const TAG_SIZE = 16
const HEADER_SIZE = 56
const STRIDE = CHUNK_SIZE + TAG_SIZE
const encoder = new TextEncoder()
const STREAM_PATH_PREFIX = '/__atoll-media/'

const concatBytes = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

const decodeBase64Url = (value) => {
  if (typeof value !== 'string' || !value) throw new Error('missing input key')
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

const xorNonce = (baseNonce, counter) => {
  const nonce = baseNonce.slice()
  const counterBytes = new Uint8Array(4)
  new DataView(counterBytes.buffer).setUint32(0, counter >>> 0, false)
  for (let i = 0; i < 4; i += 1) {
    nonce[baseNonce.length - 4 + i] ^= counterBytes[i]
  }
  return nonce
}

const c2spInfo = (salt, purpose, roomId) => concatBytes(
  encoder.encode('c2sp.org/chunked-encryption@v1+'),
  encoder.encode('AEAD_AES_256_GCM'),
  new Uint8Array([0]),
  salt,
  encoder.encode('attachment'),
  new Uint8Array([0]),
  encoder.encode(purpose),
  new Uint8Array([0]),
  encoder.encode(roomId)
)

/** Parses a single HTTP byte range. Returns null when no Range was sent. */
export function parseByteRange(header, totalSize) {
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    throw new RangeError('invalid total size')
  }
  if (header == null) return null
  const raw = String(header).trim()
  if (!raw) return null
  if (!raw.startsWith('bytes=')) throw new RangeError('unsupported range unit')
  const spec = raw.slice('bytes='.length).trim()
  if (!spec || spec.includes(',')) throw new RangeError('multiple ranges are not supported')

  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1))
    if (!Number.isSafeInteger(suffix) || suffix <= 0) throw new RangeError('invalid suffix range')
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 }
  }

  const dash = spec.indexOf('-')
  if (dash < 0) throw new RangeError('invalid range')
  const startText = spec.slice(0, dash)
  const endText = spec.slice(dash + 1)
  if (!startText || !/^\d+$/.test(startText)) throw new RangeError('invalid range start')
  if (endText && !/^\d+$/.test(endText)) throw new RangeError('invalid range end')
  const start = Number(startText)
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    throw new RangeError('range starts beyond end')
  }
  if (!endText) return { start, end: totalSize - 1 }
  const parsedEnd = Number(endText)
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) throw new RangeError('invalid range end')
  return { start, end: Math.min(parsedEnd, totalSize - 1) }
}

/** Derives the file key and nonce base from the encrypted header. */
export async function deriveC2spKeys(headerBytes, inputKey, { purpose = 'message', roomId = '' } = {}) {
  const header = headerBytes instanceof Uint8Array ? headerBytes : new Uint8Array(headerBytes)
  if (header.byteLength < HEADER_SIZE) throw new Error('C2SP header is truncated')
  const salt = header.slice(0, 24)
  const commitment = header.slice(24, HEADER_SIZE)
  const ikm = await crypto.subtle.importKey('raw', inputKey, 'HKDF', false, ['deriveBits'])
  const material = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(0),
    info: c2spInfo(salt, purpose, roomId)
  }, ikm, (32 + 12 + 32) * 8))
  for (let i = 0; i < 32; i += 1) {
    if (commitment[i] !== material[44 + i]) throw new Error('C2SP commitment verification failed')
  }
  const key = await crypto.subtle.importKey('raw', material.slice(0, 32), 'AES-GCM', false, ['decrypt'])
  return { key, baseNonce: material.slice(32, 44) }
}

export async function decryptC2spChunk(ciphertext, key, baseNonce, index) {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: xorNonce(baseNonce, index), tagLength: 128 },
    key,
    ciphertext
  ))
}

const readHeaderValue = (res, name) => res?.headers?.get?.(name) ?? null

const normalizeRangeResponse = (res, start, end) => {
  const length = end - start + 1
  const contentRange = readHeaderValue(res, 'content-range')
  if (contentRange) {
    const match = /^bytes\s+(\d+)-(\d+)\/(?:\d+|\*)$/i.exec(contentRange.trim())
    if (!match) return null
    const responseStart = Number(match[1])
    if (responseStart === start) return { offset: 0, length }
    if (responseStart === 0) return { offset: start, length }
    return null
  }
  if (res.status === 200) return { offset: start, length }
  if (res.status === 206) return { offset: 0, length }
  return null
}

/**
 * Creates an isolated in-memory stream manager. Exported so unit tests can
 * exercise range mapping/decryption with a fake fetch.
 */
export function createMediaStreamManager(options = {}) {
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args))
  const readToken = options.readToken ?? readSessionToken
  const now = options.now ?? (() => Date.now())
  // 2048 chunks = 32 MiB memory-only cache; capped dynamically per window.
  const maxChunksPerStream = options.maxChunksPerStream ?? 2048
  const prefetchConcurrency = options.prefetchConcurrency ?? 4
  const prefetchBatchChunks = options.prefetchBatchChunks ?? 128
  const maxStreams = options.maxStreams ?? 8
  const ttlMs = options.ttlMs ?? 2 * 60 * 60 * 1000
  const idleMs = options.idleMs ?? 15 * 60 * 1000
  const streams = new Map()

  const isAbortError = (error) => error?.name === 'AbortError'

  const chunkCountFor = (stream) => Math.ceil(stream.paddedSize / CHUNK_SIZE)

  const chunkPlainLength = (stream, index) => {
    if (index < 0 || index >= chunkCountFor(stream)) throw new RangeError('chunk out of range')
    if (index < chunkCountFor(stream) - 1) return CHUNK_SIZE
    return stream.paddedSize - index * CHUNK_SIZE
  }

  const chunkCipherStart = (stream, index) => HEADER_SIZE + index * STRIDE

  const chunkCipherLength = (stream, index) => chunkPlainLength(stream, index) + TAG_SIZE

  const chunkCipherEnd = (stream, index) => {
    const start = chunkCipherStart(stream, index)
    const computed = start + chunkCipherLength(stream, index) - 1
    return stream.encryptedSize > 0 ? Math.min(computed, stream.encryptedSize - 1) : computed
  }

  const touchChunk = (stream, index) => {
    const value = stream.cache.get(index)
    if (!value) return null
    stream.cache.delete(index)
    stream.cache.set(index, value)
    return value
  }

  const cacheChunk = (stream, index, plaintext) => {
    const isNew = !stream.cache.has(index)
    if (isNew) stream.cumulativeDecryptedBytes += plaintext.byteLength
    if (stream.cache.has(index)) stream.cache.delete(index)
    stream.cache.set(index, plaintext)
    trimCache(stream)
  }

  const trimCache = (stream) => {
    const prefetch = stream.prefetch
    const hasWindow = prefetch && prefetch.toChunk >= prefetch.fromChunk
    while (stream.cache.size > stream.cacheLimitChunks) {
      let victim = null
      // Prefer dropping old chunks behind the playback window first.
      for (const index of stream.cache.keys()) {
        if (!hasWindow || index < prefetch.fromChunk) {
          victim = index
          break
        }
      }
      if (victim === null) {
        for (const index of stream.cache.keys()) {
          if (index > prefetch.toChunk) {
            victim = index
            break
          }
        }
      }
      // Every cached chunk is inside the active window; keep it so the
      // prebuffer target can be completed.
      if (victim === null) break
      stream.cache.delete(victim)
    }
  }

  const rangeCached = (stream, first, last) => {
    for (let index = first; index <= last; index += 1) {
      if (!stream.cache.has(index)) return false
    }
    return true
  }

  const flushWaitersError = (stream, error) => {
    if (!stream.prefetch?.waiters.length) return
    const waiters = stream.prefetch.waiters
    stream.prefetch.waiters = []
    for (const waiter of waiters) waiter.reject(error)
  }

  const settleWaiters = (stream) => {
    const prefetch = stream.prefetch
    if (!prefetch?.waiters.length) return
    const remaining = []
    for (const waiter of prefetch.waiters) {
      if (!rangeCached(stream, waiter.fromChunk, waiter.toChunk)) {
        remaining.push(waiter)
        continue
      }
      const elapsedMs = Math.max(1, now() - waiter.startedAt)
      const newBytes = Math.max(0, stream.cumulativeDecryptedBytes - waiter.startBytes)
      waiter.resolve({
        ready: true,
        rateBps: newBytes > 0 ? (newBytes * 1000) / elapsedMs : Infinity,
        bufferedBytes: (waiter.toChunk - waiter.fromChunk + 1) * CHUNK_SIZE
      })
    }
    prefetch.waiters = remaining
  }

  const removeStream = (id) => {
    const stream = streams.get(id)
    if (!stream) return false
    streams.delete(id)
    if (stream.prefetch) {
      for (const job of stream.prefetch.jobs.values()) {
        try { job.controller.abort() } catch {}
      }
      stream.prefetch.jobs.clear()
      const waiters = stream.prefetch.waiters
      stream.prefetch.waiters = []
      for (const waiter of waiters) waiter.reject(new DOMException('Stream closed', 'AbortError'))
    }
    try { stream.abortController.abort() } catch {}
    stream.cache.clear()
    stream.inflight.clear()
    stream.cryptPromise = null
    return true
  }

  const purgeExpired = () => {
    const at = now()
    for (const [id, stream] of streams) {
      if (at - stream.createdAt > ttlMs || at - stream.lastAccessAt > idleMs) removeStream(id)
    }
  }

  const getStream = (id) => {
    purgeExpired()
    const stream = streams.get(id)
    if (!stream) return null
    stream.lastAccessAt = now()
    return stream
  }

  const fetchEncryptedRange = async (stream, start, end, options = {}) => {
    const { retried = false, signal = stream.abortController.signal } = options
    if (stream.abortController.signal.aborted || signal.aborted) {
      throw new DOMException('Stream closed', 'AbortError')
    }
    let token = stream.token
    if (!token) {
      token = await readToken()
      if (token) stream.token = token
    }
    if (!token) throw new Error('Not authenticated')
    const res = await fetchImpl(
      `${stream.origin}/api/v1/attachments/${encodeURIComponent(stream.serverAttachmentId)}`,
      {
        headers: {
          Range: `bytes=${start}-${end}`,
          authorization: `Bearer ${token}`
        },
        signal
      }
    )
    if (res.status === 401 && !retried) {
      const fresh = await readToken()
      if (fresh && fresh !== token) {
        stream.token = fresh
        return fetchEncryptedRange(stream, start, end, { retried: true, signal })
      }
    }
    if (!res.ok) throw new Error(`Attachment range request failed (${res.status})`)
    const body = new Uint8Array(await res.arrayBuffer())
    const normalized = normalizeRangeResponse(res, start, end)
    if (!normalized) throw new Error('Unexpected attachment range response')
    const slice = body.subarray(normalized.offset, normalized.offset + normalized.length)
    if (slice.byteLength !== normalized.length) throw new Error('Attachment range response is truncated')
    return slice
  }

  const ensureCrypto = (stream) => {
    if (!stream.cryptPromise) {
      const headerPromise = fetchEncryptedRange(stream, 0, HEADER_SIZE - 1)
      stream.cryptPromise = headerPromise
        .then((header) => deriveC2spKeys(header, stream.inputKey, {
          purpose: stream.purpose,
          roomId: stream.roomId
        }))
        .catch((error) => {
          stream.cryptPromise = null
          throw error
        })
    }
    return stream.cryptPromise
  }

  const fetchChunksRun = (stream, first, last, options = {}) => {
    const signal = options.signal ?? stream.abortController.signal
    const deferred = []
    for (let index = first; index <= last; index += 1) {
      let resolve
      let reject
      const promise = new Promise((res, rej) => { resolve = res; reject = rej })
      promise.catch(() => {})
      stream.inflight.set(index, promise)
      deferred.push({ index, promise, resolve, reject })
    }
    ;(async () => {
      try {
        let crypt
        let ciphertext
        if (first === 0 && !stream.cryptPromise) {
          // The common first range request can carry the C2SP header and the
          // first chunk batch in one round trip. Publish a shared promise
          // immediately so concurrent prefetch batches wait for this header
          // instead of issuing a second header request.
          let resolveCrypto
          let rejectCrypto
          const cryptDeferred = new Promise((resolve, reject) => {
            resolveCrypto = resolve
            rejectCrypto = reject
          })
          cryptDeferred.catch(() => {})
          stream.cryptPromise = cryptDeferred
          try {
            const combined = await fetchEncryptedRange(stream, 0, chunkCipherEnd(stream, last), { signal })
            if (combined.byteLength < HEADER_SIZE) throw new Error('C2SP header is truncated')
            const derived = await deriveC2spKeys(combined.subarray(0, HEADER_SIZE), stream.inputKey, {
              purpose: stream.purpose,
              roomId: stream.roomId
            })
            if (stream.cryptPromise === cryptDeferred) stream.cryptPromise = derived
            resolveCrypto(derived)
            crypt = derived
            ciphertext = combined.subarray(HEADER_SIZE)
          } catch (error) {
            if (stream.cryptPromise === cryptDeferred) stream.cryptPromise = null
            rejectCrypto(error)
            throw error
          }
        } else {
          const start = chunkCipherStart(stream, first)
          const end = chunkCipherEnd(stream, last)
          ;[crypt, ciphertext] = await Promise.all([
            ensureCrypto(stream),
            fetchEncryptedRange(stream, start, end, { signal })
          ])
        }
        let offset = 0
        const slices = deferred.map((item) => {
          const length = chunkCipherLength(stream, item.index)
          const slice = ciphertext.subarray(offset, offset + length)
          if (slice.byteLength !== length) throw new Error('Encrypted chunk is truncated')
          offset += length
          return slice
        })
        if (offset !== ciphertext.byteLength) throw new Error('Unexpected trailing encrypted bytes')
        const plaintexts = await Promise.all(deferred.map((item, at) => (
          decryptC2spChunk(slices[at], crypt.key, crypt.baseNonce, item.index)
        )))
        deferred.forEach((item, at) => {
          cacheChunk(stream, item.index, plaintexts[at])
          item.resolve(plaintexts[at])
        })
        settleWaiters(stream)
      } catch (error) {
        for (const item of deferred) {
          if (stream.inflight.get(item.index) === item.promise) {
            stream.inflight.delete(item.index)
          }
        }
        for (const item of deferred) item.reject(error)
      } finally {
        for (const item of deferred) {
          if (stream.inflight.get(item.index) === item.promise) {
            stream.inflight.delete(item.index)
          }
        }
      }
    })()
    return Promise.all(deferred.map((item) => item.promise))
  }

  const getChunks = async (stream, first, last) => {
    let attempt = 0
    while (true) {
      const waits = []
      let runStart = null
      let runEnd = null
      const flush = () => {
        if (runStart === null) return
        waits.push(fetchChunksRun(stream, runStart, runEnd))
        runStart = null
        runEnd = null
      }
      for (let index = first; index <= last; index += 1) {
        if (stream.cache.has(index)) {
          touchChunk(stream, index)
          continue
        }
        const inflight = stream.inflight.get(index)
        if (inflight) {
          flush()
          waits.push(inflight)
          continue
        }
        if (runStart === null) {
          runStart = index
          runEnd = index
        } else if (index === runEnd + 1) {
          runEnd = index
        } else {
          flush()
          runStart = index
          runEnd = index
        }
      }
      flush()
      try {
        await Promise.all(waits)
        break
      } catch (error) {
        // A cancelled prefetch job can reject chunks that a foreground body
        // is waiting on; retry those chunks with a foreground fetch.
        if (stream.abortController.signal.aborted || !isAbortError(error) || attempt >= 2) throw error
        attempt += 1
      }
    }
    return Array.from({ length: last - first + 1 }, (_, offset) => {
      const chunk = touchChunk(stream, first + offset)
      if (!chunk) throw new Error('Decrypted chunk missing from cache')
      return chunk
    })
  }

  const pumpPrefetch = (stream) => {
    const prefetch = stream.prefetch
    if (!prefetch || prefetch.failed || prefetch.toChunk < prefetch.fromChunk) return
    while (prefetch.jobs.size < prefetchConcurrency) {
      let cursor = prefetch.fromChunk
      while (cursor <= prefetch.toChunk && (stream.cache.has(cursor) || stream.inflight.has(cursor))) {
        cursor += 1
      }
      if (cursor > prefetch.toChunk) break
      const first = cursor
      const maxLast = Math.min(prefetch.toChunk, first + prefetchBatchChunks - 1)
      let last = first
      while (last + 1 <= maxLast && !stream.cache.has(last + 1) && !stream.inflight.has(last + 1)) {
        last += 1
      }
      const key = `${first}:${last}`
      const controller = new AbortController()
      const job = { first, last, controller, promise: null }
      prefetch.jobs.set(key, job)
      job.promise = fetchChunksRun(stream, first, last, { signal: controller.signal })
        .catch((error) => {
          if (isAbortError(error) || controller.signal.aborted || stream.abortController.signal.aborted) return
          prefetch.failed = error
          flushWaitersError(stream, error)
        })
        .finally(() => {
          if (prefetch.jobs.get(key) === job) prefetch.jobs.delete(key)
          if (stream.abortController.signal.aborted) return
          settleWaiters(stream)
          pumpPrefetch(stream)
        })
    }
  }

  const createBody = (stream, start, end) => {
    let offset = start
    let cancelled = false
    const startupChunks = 32
    const batchChunks = prefetchBatchChunks
    const lastRangeChunk = Math.floor(end / CHUNK_SIZE)
    return new ReadableStream({
      async pull(controller) {
        if (cancelled) return
        if (offset > end) {
          controller.close()
          return
        }
        const firstChunk = Math.floor(offset / CHUNK_SIZE)
        const pullBatchChunks = offset === start ? startupChunks : batchChunks
        const lastChunk = Math.min(lastRangeChunk, firstChunk + pullBatchChunks - 1)
        try {
          const chunks = await getChunks(stream, firstChunk, lastChunk)
          if (cancelled) return
          const endGlobal = Math.min(end, (lastChunk + 1) * CHUNK_SIZE - 1)
          const output = new Uint8Array(endGlobal - offset + 1)
          let writeAt = 0
          for (let index = firstChunk; index <= lastChunk; index += 1) {
            const chunk = chunks[index - firstChunk]
            const localStart = index === firstChunk ? offset - index * CHUNK_SIZE : 0
            const localEnd = index === lastChunk
              ? endGlobal - index * CHUNK_SIZE + 1
              : Math.min(chunk.byteLength, CHUNK_SIZE)
            const piece = chunk.subarray(localStart, localEnd)
            output.set(piece, writeAt)
            writeAt += piece.byteLength
          }
          offset = endGlobal + 1
          controller.enqueue(output)
          if (offset > end) controller.close()
        } catch (error) {
          if (!cancelled) controller.error(error)
        }
      },
      cancel() {
        cancelled = true
      }
    }, { highWaterMark: 1 })
  }

  const responseHeaders = (stream, range, length) => {
    const headers = new Headers({
      'content-type': stream.mimeType,
      'content-length': String(length),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    })
    if (range) headers.set('content-range', `bytes ${range.start}-${range.end}/${stream.totalSize}`)
    return headers
  }

  return {
    openStream(streamId, meta, token, clientId = '') {
      purgeExpired()
      if (typeof streamId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(streamId)) {
        throw new Error('invalid stream id')
      }
      if (!meta || typeof meta !== 'object') throw new Error('missing stream metadata')
      const serverAttachmentId = String(meta.serverAttachmentId ?? '')
      if (!serverAttachmentId) throw new Error('missing attachment id')
      const inputKey = decodeBase64Url(meta.inputKey)
      if (inputKey.byteLength !== 32) throw new Error('invalid attachment key')
      const totalSize = Number(meta.originalPlaintextSize)
      const paddedSize = Number(meta.paddedSize)
      const encryptedSize = Number(meta.encryptedSize) || 0
      if (!Number.isSafeInteger(totalSize) || totalSize <= 0) throw new Error('invalid plaintext size')
      if (!Number.isSafeInteger(paddedSize) || paddedSize < totalSize) throw new Error('invalid padded size')
      const mimeType = String(meta.mimeType || 'application/octet-stream').replace(/[\r\n]/g, '')
      if (!mimeType) throw new Error('missing media type')
      const purpose = String(meta.purpose || 'message')
      const roomId = String(meta.roomId || '')
      let origin = ''
      if (meta.origin) {
        const parsed = new URL(String(meta.origin))
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('invalid attachment origin')
        }
        origin = parsed.origin
      }
      if (streams.has(streamId)) removeStream(streamId)
      while (streams.size >= maxStreams) {
        const oldest = [...streams.entries()].sort((a, b) => a[1].lastAccessAt - b[1].lastAccessAt)[0]
        if (!oldest) break
        removeStream(oldest[0])
      }
      const at = now()
      streams.set(streamId, {
        id: streamId,
        clientId: String(clientId || ''),
        serverAttachmentId,
        inputKey,
        purpose,
        roomId,
        origin,
        totalSize,
        paddedSize,
        encryptedSize,
        mimeType,
        token: typeof token === 'string' && token ? token : null,
        createdAt: at,
        lastAccessAt: at,
        abortController: new AbortController(),
        cryptPromise: null,
        cache: new Map(),
        inflight: new Map(),
        cacheLimitChunks: maxChunksPerStream,
        cumulativeDecryptedBytes: 0,
        prefetch: {
          fromByte: 0,
          aheadBytes: 0,
          fromChunk: 0,
          toChunk: -1,
          jobs: new Map(),
          waiters: [],
          failed: null
        }
      })
      return { streamId, url: `${STREAM_PATH_PREFIX}${streamId}` }
    },

    setWindow(streamId, fromByte = 0, aheadBytes = 0, clientId = '', wait = false, waitBytes = aheadBytes) {
      const stream = getStream(streamId)
      if (!stream) return Promise.reject(new Error('Stream not found'))
      if (clientId && stream.clientId && clientId !== stream.clientId) {
        return Promise.reject(new Error('Stream not found'))
      }
      const total = stream.totalSize
      const maxWindowChunks = Math.max(1, maxChunksPerStream - prefetchBatchChunks * prefetchConcurrency - 16)
      const maxAheadBytes = maxWindowChunks * CHUNK_SIZE
      let start = Math.floor(Number(fromByte) || 0)
      if (!Number.isFinite(start) || start < 0) start = 0
      if (start >= total) start = Math.max(0, total - 1)
      const clampAhead = (value) => {
        const parsed = Math.floor(Number(value) || 0)
        if (!Number.isFinite(parsed) || parsed < 0) return Math.min(CHUNK_SIZE, total - start)
        return Math.max(Math.min(CHUNK_SIZE, total - start), Math.min(parsed, total - start, maxAheadBytes))
      }
      const lookahead = clampAhead(aheadBytes)
      const targetAhead = wait ? clampAhead(waitBytes) : 0
      const ahead = Math.max(lookahead, targetAhead)
      const fromChunk = Math.floor(start / CHUNK_SIZE)
      const toChunk = Math.min(
        chunkCountFor(stream) - 1,
        Math.floor((start + Math.max(1, ahead) - 1) / CHUNK_SIZE)
      )
      const targetToChunk = wait
        ? Math.min(toChunk, Math.floor((start + Math.max(1, targetAhead) - 1) / CHUNK_SIZE))
        : toChunk
      const prefetch = stream.prefetch
      prefetch.fromByte = start
      prefetch.aheadBytes = ahead
      prefetch.fromChunk = fromChunk
      prefetch.toChunk = toChunk
      prefetch.failed = null
      // Drop waiters whose requested region is no longer part of the window.
      if (prefetch.waiters.length) {
        const keep = []
        for (const waiter of prefetch.waiters) {
          if (waiter.fromChunk >= fromChunk && waiter.toChunk <= targetToChunk) keep.push(waiter)
          else waiter.reject(new DOMException('Window changed', 'AbortError'))
        }
        prefetch.waiters = keep
      }
      // Cancel bulk jobs outside the new playback window (seek / jump).
      for (const job of prefetch.jobs.values()) {
        if (job.last < fromChunk || job.first > toChunk) {
          try { job.controller.abort() } catch {}
        }
      }
      trimCache(stream)
      pumpPrefetch(stream)
      if (!wait) return Promise.resolve(null)
      if (rangeCached(stream, fromChunk, targetToChunk)) {
        return Promise.resolve({
          ready: true,
          rateBps: Infinity,
          bufferedBytes: (targetToChunk - fromChunk + 1) * CHUNK_SIZE
        })
      }
      const startedAt = now()
      const startBytes = stream.cumulativeDecryptedBytes
      return new Promise((resolve, reject) => {
        const waiter = {
          fromChunk,
          toChunk: targetToChunk,
          startedAt,
          startBytes,
          resolve,
          reject
        }
        prefetch.waiters.push(waiter)
        pumpPrefetch(stream)
        settleWaiters(stream)
      })
    },

    closeStream(streamId, clientId = '') {
      const stream = streams.get(streamId)
      if (!stream) return false
      if (clientId && stream.clientId && clientId !== stream.clientId) return false
      return removeStream(streamId)
    },

    closeAllForClient(clientId = '') {
      if (!clientId) return 0
      let closed = 0
      for (const [id, stream] of [...streams]) {
        if (stream.clientId === clientId) {
          removeStream(id)
          closed += 1
        }
      }
      return closed
    },

    handleRequest(request, clientId = '') {
      return (async () => {
        const url = new URL(request.url)
        if (!url.pathname.startsWith(STREAM_PATH_PREFIX)) return null
        const streamId = decodeURIComponent(url.pathname.slice(STREAM_PATH_PREFIX.length))
        const stream = getStream(streamId)
        if (!stream) {
          return new Response('Not found', {
            status: 404,
            headers: { 'cache-control': 'no-store' }
          })
        }
        if (clientId && stream.clientId && clientId !== stream.clientId) {
          return new Response('Not found', {
            status: 404,
            headers: { 'cache-control': 'no-store' }
          })
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response('Method not allowed', {
            status: 405,
            headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' }
          })
        }
        let range = null
        try {
          range = parseByteRange(request.headers.get('range'), stream.totalSize)
        } catch {
          return new Response(null, {
            status: 416,
            headers: {
              'content-range': `bytes */${stream.totalSize}`,
              'accept-ranges': 'bytes',
              'cache-control': 'no-store'
            }
          })
        }
        if (!range) {
          const headers = responseHeaders(stream, null, stream.totalSize)
          if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
          return new Response(createBody(stream, 0, stream.totalSize - 1), { status: 200, headers })
        }
        const headers = responseHeaders(stream, range, range.end - range.start + 1)
        if (request.method === 'HEAD') return new Response(null, { status: 206, headers })
        return new Response(createBody(stream, range.start, range.end), { status: 206, headers })
      })()
    },

    purgeExpired,
    stats() {
      return {
        streams: streams.size,
        chunks: [...streams.values()].reduce((sum, stream) => sum + stream.cache.size, 0),
        bytes: [...streams.values()].reduce((sum, stream) => {
          let total = 0
          for (const chunk of stream.cache.values()) total += chunk.byteLength
          return sum + total
        }, 0)
      }
    }
  }
}

/** Installs the media stream fetch/message handlers on a ServiceWorkerGlobalScope. */
export function installMediaStreamWorker(scope) {
  const manager = createMediaStreamManager()
  scope.addEventListener('message', (event) => {
    const data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'ATOLL_MEDIA_STREAM_PING') {
      event.ports?.[0]?.postMessage({ type: 'ATOLL_MEDIA_STREAM_PONG', features: ['buffer-v1'] })
      return
    }
    if (data.type === 'ATOLL_MEDIA_STREAM_WINDOW') {
      void manager.setWindow(
        data.streamId,
        data.fromByte,
        data.lookaheadBytes ?? data.aheadBytes,
        event.source?.id ?? '',
        false
      ).catch(() => {})
      return
    }
    if (data.type === 'ATOLL_MEDIA_STREAM_BUFFER') {
      const port = event.ports?.[0]
      manager.setWindow(
        data.streamId,
        data.fromByte,
        data.lookaheadBytes ?? data.aheadBytes,
        event.source?.id ?? '',
        true,
        data.aheadBytes
      ).then((result) => {
        port?.postMessage({
          type: 'ATOLL_MEDIA_STREAM_BUFFERED',
          requestId: data.requestId,
          ok: true,
          ...result
        })
      }).catch((error) => {
        port?.postMessage({
          type: 'ATOLL_MEDIA_STREAM_BUFFERED',
          requestId: data.requestId,
          ok: false,
          error: String(error?.message || error)
        })
      })
      return
    }
    if (data.type === 'ATOLL_MEDIA_STREAM_OPEN') {
      const port = event.ports?.[0]
      try {
        const opened = manager.openStream(data.streamId, data.meta, data.token, event.source?.id ?? '')
        port?.postMessage({ type: 'ATOLL_MEDIA_STREAM_OPENED', streamId: data.streamId, ok: true, ...opened })
      } catch (error) {
        port?.postMessage({
          type: 'ATOLL_MEDIA_STREAM_OPENED',
          streamId: data.streamId,
          ok: false,
          error: String(error?.message || error)
        })
      }
      return
    }
    if (data.type === 'ATOLL_MEDIA_STREAM_CLOSE') {
      manager.closeStream(data.streamId, event.source?.id ?? '')
      return
    }
    if (data.type === 'ATOLL_MEDIA_STREAM_CLOSE_ALL') {
      manager.closeAllForClient(event.source?.id ?? '')
    }
  })
  scope.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url)
    if (url.origin !== scope.location.origin) return
    if (!url.pathname.startsWith(STREAM_PATH_PREFIX)) return
    event.respondWith(manager.handleRequest(event.request, event.clientId ?? ''))
  })
  return manager
}
