import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encryptAttachment, bytesToBase64Url } from '../src/lib/c2sp.js'
import {
  createMediaStreamManager,
  parseByteRange
} from '../public/media-stream-sw.js'

const readAll = async (response) => new Uint8Array(await response.arrayBuffer())

const makeFixture = async (size = 40_000) => {
  const plaintext = new Uint8Array(size)
  for (let i = 0; i < size; i += 1) plaintext[i] = (i * 31 + 7) & 0xff
  const encrypted = await encryptAttachment(plaintext, { roomId: 'room-1', purpose: 'message' })
  const ciphertext = encrypted.ciphertext
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const range = init.headers?.Range ?? init.headers?.range ?? ''
    calls.push({ url: String(url), range, authorization: init.headers?.authorization, signal: init.signal })
    const match = /^bytes=(\d+)-(\d+)$/.exec(String(range))
    if (!match) return new Response(ciphertext, { status: 200 })
    const start = Number(match[1])
    const end = Math.min(Number(match[2]), ciphertext.byteLength - 1)
    const slice = ciphertext.slice(start, end + 1)
    return new Response(slice, {
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'content-range': `bytes ${start}-${end}/${ciphertext.byteLength}`
      }
    })
  }
  const meta = {
    serverAttachmentId: 'server-att-1',
    inputKey: bytesToBase64Url(encrypted.inputKey),
    mimeType: 'video/mp4',
    purpose: 'message',
    roomId: 'room-1',
    originalPlaintextSize: plaintext.byteLength,
    paddedSize: encrypted.paddedSize,
    encryptedSize: encrypted.encryptedSize
  }
  return { plaintext, encrypted, ciphertext, calls, fetchImpl, meta }
}

const createHarness = async (options = {}) => {
  const fixture = await makeFixture(options.size)
  const manager = createMediaStreamManager({
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'fallback-token',
    now: options.now,
    idleMs: options.idleMs,
    ttlMs: options.ttlMs
  })
  manager.openStream('stream_12345678', fixture.meta, 'session-token', 'client-1')
  return { ...fixture, manager }
}

test('parseByteRange matches the server single-range contract', () => {
  assert.equal(parseByteRange(null, 100), null)
  assert.deepEqual(parseByteRange('bytes=0-9', 100), { start: 0, end: 9 })
  assert.deepEqual(parseByteRange('bytes=10-', 100), { start: 10, end: 99 })
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99 })
  assert.deepEqual(parseByteRange('bytes=0-999', 100), { start: 0, end: 99 })
  assert.throws(() => parseByteRange('items=0-1', 100), /unsupported/)
  assert.throws(() => parseByteRange('bytes=0-1,3-4', 100), /multiple/)
  assert.throws(() => parseByteRange('bytes=100-', 100), /beyond/)
  assert.throws(() => parseByteRange('bytes=9-2', 100), /invalid/)
  assert.throws(() => parseByteRange('bytes=-0', 100), /invalid/)
})

test('streaming decrypts a range spanning two C2SP chunks and fetches only those bytes', async () => {
  const { plaintext, calls, manager, meta } = await createHarness()
  const request = new Request('https://app.test/__atoll-media/stream_12345678', {
    headers: { Range: 'bytes=0-20000' }
  })
  const response = await manager.handleRequest(request, 'client-1')
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-type'), 'video/mp4')
  assert.equal(response.headers.get('accept-ranges'), 'bytes')
  assert.equal(response.headers.get('content-range'), `bytes 0-20000/${plaintext.byteLength}`)
  assert.equal(response.headers.get('content-length'), '20001')
  const body = await readAll(response)
  assert.deepEqual([...body], [...plaintext.slice(0, 20001)])

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/v1/attachments/server-att-1')
  // One contiguous encrypted fetch covers the header and both requested chunks.
  assert.equal(calls[0].range, `bytes=0-${56 + 2 * (16384 + 16) - 1}`)
  assert.equal(calls[0].authorization, 'Bearer session-token')
  assert.match(String(manager.openStream ? 'ok' : ''), /ok/)

  // Repeated reads reuse decrypted chunks from the in-memory cache.
  const second = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_12345678', {
    headers: { Range: 'bytes=0-20000' }
  }), 'client-1')
  assert.deepEqual([...(await readAll(second))], [...plaintext.slice(0, 20001)])
  assert.equal(calls.length, 1)
  assert.ok(manager.stats().chunks >= 2)
})

test('a tail range fetches only the header and tail chunks needed for seeking', async () => {
  const { plaintext, calls, manager } = await createHarness({ size: 70_000 })
  const start = plaintext.byteLength - 900
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_12345678', {
    headers: { Range: `bytes=${start}-` }
  }), 'client-1')
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), `bytes ${start}-${plaintext.byteLength - 1}/${plaintext.byteLength}`)
  const body = await readAll(response)
  assert.deepEqual([...body], [...plaintext.slice(start)])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].range, 'bytes=0-55')
  const lastChunk = Math.floor((plaintext.byteLength - 1) / 16384)
  const chunkStart = 56 + lastChunk * (16384 + 16)
  assert.equal(calls[1].range, `bytes=${chunkStart}-${chunkStart + 16384 + 16 - 1}`)
  assert.ok(calls[1].range.endsWith(String(chunkStart + 16384 + 16 - 1)))
})

test('streaming a bare GET pulls a small startup batch without downloading the file', async () => {
  const { plaintext, calls, manager } = await createHarness({ size: 3_000_000 })
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_12345678'), 'client-1')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-length'), String(plaintext.byteLength))
  const reader = response.body.getReader()
  const first = await reader.read()
  assert.equal(first.done, false)
  // The first response uses a small 512 KiB startup batch, not the whole file.
  assert.equal(first.value.byteLength, 32 * 16384)
  assert.deepEqual([...first.value], [...plaintext.slice(0, 32 * 16384)])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].range, `bytes=0-${56 + 32 * 16400 - 1}`)
  await reader.cancel()
})

test('setWindow prebuffers the target in parallel and reports throughput', async () => {
  const fixture = await makeFixture(1_200_000)
  let active = 0
  let maxActive = 0
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 4,
    fetchImpl: async (url, init) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      try { return await fixture.fetchImpl(url, init) } finally { active -= 1 }
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_prefetch', fixture.meta, 'session-token', 'client-1')
  const targetBytes = 900_000
  const result = await manager.setWindow('stream_prefetch', 0, targetBytes, 'client-1', true)
  assert.equal(result.ready, true)
  assert.ok(result.rateBps > 0)
  assert.ok(result.bufferedBytes >= targetBytes)
  assert.ok(maxActive >= 3, `expected parallel prefetch, max active was ${maxActive}`)
  assert.ok(fixture.calls.some((call) => call.range.startsWith('bytes=0-')))
  // Reading the prebuffered window is served entirely from memory.
  const before = fixture.calls.length
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_prefetch', {
    headers: { Range: 'bytes=0-99999' }
  }), 'client-1')
  assert.deepEqual([...(await readAll(response))], [...fixture.plaintext.slice(0, 100000)])
  assert.equal(fixture.calls.length, before)
})

test('lookahead prefetch keeps filling past the prebuffer target', async () => {
  const fixture = await makeFixture(2_000_000)
  let active = 0
  let maxActive = 0
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 8,
    prefetchConcurrency: 2,
    fetchImpl: async (url, init) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 8))
      try { return await fixture.fetchImpl(url, init) } finally { active -= 1 }
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_lookahead', fixture.meta, 'token', 'client-1')
  // Wait only for 150 KB, but ask the worker to keep a 600 KB lookahead
  // window prefetched continuously.
  const result = await manager.setWindow('stream_lookahead', 0, 600_000, 'client-1', true, 150_000)
  assert.equal(result.ready, true)
  assert.equal(result.bufferedBytes, 10 * 16384)
  const deadline = Date.now() + 2000
  const expectedChunks = Math.ceil(600_000 / 16384)
  while (manager.stats().chunks < expectedChunks && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(manager.stats().chunks >= expectedChunks, `expected lookahead prefetch of ${expectedChunks} chunks, got ${manager.stats().chunks}`)
  assert.ok(maxActive <= 2, `expected prefetch concurrency <= 2, got ${maxActive}`)
  // Reading any chunk in the lookahead window now avoids further fetches.
  const before = fixture.calls.length
  const offset = 20 * 16384
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_lookahead', {
    headers: { Range: `bytes=${offset}-${offset + 1023}` }
  }), 'client-1')
  assert.deepEqual([...(await readAll(response))], [...fixture.plaintext.slice(offset, offset + 1024)])
  assert.equal(fixture.calls.length, before)
})

test('prefetch starts with a small combined header batch before expanding', async () => {
  const fixture = await makeFixture(1_500_000)
  const manager = createMediaStreamManager({
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'token'
  })
  manager.openStream('stream_startup', fixture.meta, 'token', 'client-1')
  manager.setWindow('stream_startup', 0, 1_500_000, 'client-1')
  const deadline = Date.now() + 1000
  while (fixture.calls.length < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(fixture.calls[0].range, `bytes=0-${56 + 32 * 16400 - 1}`)
  manager.closeStream('stream_startup', 'client-1')
})

test('paused streams stop launching prefetch jobs until resumed', async () => {
  const fixture = await makeFixture(800_000)
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 8,
    prefetchConcurrency: 2,
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'token'
  })
  manager.openStream('stream_paused', fixture.meta, 'token', 'client-1')
  assert.equal(manager.setPaused('stream_paused', true, 'client-1'), true)
  manager.setWindow('stream_paused', 0, 500_000, 'client-1')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(fixture.calls.length, 0)
  assert.equal(manager.setPaused('stream_paused', false, 'client-1'), true)
  const deadline = Date.now() + 1000
  while (fixture.calls.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.ok(fixture.calls.length > 0)
  manager.closeStream('stream_paused', 'client-1')
})

test('streaming decrypt resolves prebuffer waiters before the full range body arrives', async () => {
  const fixture = await makeFixture(300_000)
  const batchChunks = 4
  const windowChunks = 16
  const rangeEnd = 56 + windowChunks * 16400 - 1
  const firstPartEnd = 56 + batchChunks * 16400
  let releaseRest
  const restGate = new Promise((resolve) => { releaseRest = resolve })
  let released = false
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 1,
    decryptBatchChunks: batchChunks,
    fetchImpl: async () => new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(fixture.ciphertext.slice(0, firstPartEnd))
        await restGate
        released = true
        controller.enqueue(fixture.ciphertext.slice(firstPartEnd, rangeEnd + 1))
        controller.close()
      }
    }), {
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'content-range': `bytes 0-${rangeEnd}/${fixture.ciphertext.byteLength}`
      }
    }),
    readToken: async () => 'token'
  })
  manager.openStream('stream_progressive', fixture.meta, 'token', 'client-1')
  const pending = manager.setWindow(
    'stream_progressive',
    0,
    windowChunks * 16384,
    'client-1',
    true,
    batchChunks * 16384
  )
  const result = await pending
  assert.equal(result.ready, true)
  assert.equal(released, false)
  releaseRest()
  const deadline = Date.now() + 1000
  while (manager.stats().chunks < windowChunks && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(manager.stats().chunks, windowChunks)
  manager.closeStream('stream_progressive', 'client-1')
})

test('transient prefetch failures retry with backoff without failing waiters', async () => {
  const fixture = await makeFixture(700_000)
  let attempts = 0
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 1,
    prefetchRetryBaseMs: 5,
    prefetchRetryMaxMs: 20,
    fetchImpl: async (url, init) => {
      attempts += 1
      if (attempts <= 2) throw new Error('temporary network failure')
      return fixture.fetchImpl(url, init)
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_retry', fixture.meta, 'token', 'client-1')
  const result = await manager.setWindow('stream_retry', 0, 128_000, 'client-1', true)
  assert.equal(result.ready, true)
  assert.ok(attempts >= 3)
  assert.equal(manager.stats().chunks, 8)
  manager.closeStream('stream_retry', 'client-1')
})

test('window updates do not cancel foreground demands outside the lookahead window', async () => {
  const fixture = await makeFixture(2_000_000)
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 1,
    urgentChunks: 1,
    fetchImpl: async (url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return fixture.fetchImpl(url, init)
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_demand_window', fixture.meta, 'token', 'client-1')
  manager.setWindow('stream_demand_window', 0, 300_000, 'client-1')
  const start = 1_000_000
  const bodyPromise = manager.handleRequest(new Request('https://app.test/__atoll-media/stream_demand_window', {
    headers: { Range: `bytes=${start}-${start + 999}` }
  }), 'client-1').then((response) => readAll(response))
  await new Promise((resolve) => setTimeout(resolve, 2))
  manager.setWindow('stream_demand_window', 1_200_000, 300_000, 'client-1')
  const body = await bodyPromise
  assert.deepEqual([...body], [...fixture.plaintext.slice(start, start + 1000)])
  manager.closeStream('stream_demand_window', 'client-1')
})

test('large foreground ranges use the shared prefetch scheduler', async () => {
  const fixture = await makeFixture(1_200_000)
  let active = 0
  let maxActive = 0
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 2,
    urgentChunks: 4,
    fetchImpl: async (url, init) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 8))
      try { return await fixture.fetchImpl(url, init) } finally { active -= 1 }
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_foreground', fixture.meta, 'token', 'client-1')
  const end = 500_000
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_foreground', {
    headers: { Range: `bytes=0-${end}` }
  }), 'client-1')
  const body = await readAll(response)
  assert.equal(body.byteLength, end + 1)
  assert.deepEqual([...body.subarray(0, 256)], [...fixture.plaintext.subarray(0, 256)])
  assert.deepEqual([...body.subarray(end - 255)], [...fixture.plaintext.subarray(end - 255, end + 1)])
  assert.ok(maxActive <= 2, `expected shared scheduler concurrency <= 2, got ${maxActive}`)
  manager.closeStream('stream_foreground', 'client-1')
})

test('seeking cancels stale prefetch jobs and foreground ranges still load', async () => {
  const fixture = await makeFixture(2_000_000)
  const pending = []
  const signals = []
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 4,
    fetchImpl: (url, init) => {
      signals.push(init.signal)
      if (pending.length < 3) {
        return new Promise((resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'))
          if (init.signal?.aborted) { abort(); return }
          init.signal?.addEventListener?.('abort', abort, { once: true })
          pending.push(() => fixture.fetchImpl(url, init).then(resolve, reject))
        })
      }
      return fixture.fetchImpl(url, init)
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_seek', fixture.meta, 'token', 'client-1')
  const firstWindow = manager.setWindow('stream_seek', 0, 1_500_000, 'client-1', true)
  firstWindow.catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(signals.some((signal) => signal && !signal.aborted))
  const seekStart = 1_200_000
  const result = await manager.setWindow('stream_seek', seekStart, 300_000, 'client-1', true)
  assert.equal(result.ready, true)
  // Stale prefetch jobs were aborted by the new window.
  assert.ok(signals.some((signal) => signal?.aborted))
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_seek', {
    headers: { Range: `bytes=${seekStart}-${seekStart + 4095}` }
  }), 'client-1')
  assert.equal(response.status, 206)
  assert.deepEqual([...(await readAll(response))], [...fixture.plaintext.slice(seekStart, seekStart + 4096)])
})

test('closing a stream rejects pending prebuffer waiters', async () => {
  const fixture = await makeFixture(1_000_000)
  const manager = createMediaStreamManager({
    prefetchBatchChunks: 16,
    prefetchConcurrency: 1,
    fetchImpl: () => new Promise(() => {}),
    readToken: async () => 'token'
  })
  manager.openStream('stream_closewait', fixture.meta, 'token', 'client-1')
  const wait = manager.setWindow('stream_closewait', 0, 500_000, 'client-1', true)
  await new Promise((resolve) => setTimeout(resolve, 10))
  manager.closeStream('stream_closewait', 'client-1')
  await assert.rejects(() => wait, /Stream closed|closed|Abort/i)
})

test('bufferProgress reports cached bytes for active prebuffer targets', async () => {
  const fixture = await makeFixture(500_000)
  const manager = createMediaStreamManager({
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'token'
  })
  manager.openStream('stream_progress', fixture.meta, 'token', 'client-1')
  const before = manager.bufferProgress('stream_progress', 0, 300_000, 'client-1')
  assert.equal(before.cachedBytes, 0)
  assert.equal(before.targetBytes, Math.ceil(300_000 / 16384) * 16384)
  const result = await manager.setWindow('stream_progress', 0, 300_000, 'client-1', true)
  assert.equal(result.ready, true)
  const after = manager.bufferProgress('stream_progress', 0, 300_000, 'client-1')
  assert.equal(after.cachedBytes, after.targetBytes)
  manager.closeStream('stream_progress', 'client-1')
})

test('retained cache reuses chunks across close and reopen while old URLs stay 404', async () => {
  const fixture = await makeFixture(200_000)
  const manager = createMediaStreamManager({
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'token'
  })
  manager.openStream('stream_retain_1', fixture.meta, 'token', 'client-1')
  const first = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_retain_1'), 'client-1')
  assert.deepEqual([...(await readAll(first))], [...fixture.plaintext])
  const fetchedBefore = fixture.calls.length
  assert.equal(manager.closeStream('stream_retain_1', 'client-1'), true)
  const oldResponse = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_retain_1', {
    headers: { Range: 'bytes=0-9' }
  }), 'client-1')
  assert.equal(oldResponse.status, 404)
  manager.openStream('stream_retain_2', fixture.meta, 'token', 'client-1')
  const second = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_retain_2'), 'client-1')
  assert.deepEqual([...(await readAll(second))], [...fixture.plaintext])
  assert.equal(fixture.calls.length, fetchedBefore)
  manager.closeStream('stream_retain_2', 'client-1')
})

test('retained cache expires by idle TTL and can be cleared by room', async () => {
  const fixture = await makeFixture(40_000)
  const manager = createMediaStreamManager({
    retainedIdleMs: 25,
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'token'
  })
  manager.openStream('stream_ttl_1', fixture.meta, 'token', 'client-1')
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_ttl_1', {
    headers: { Range: 'bytes=0-1000' }
  }), 'client-1')
  await readAll(response)
  const before = fixture.calls.length
  manager.closeStream('stream_ttl_1', 'client-1')
  assert.equal(manager.stats().retainedEntries, 1)
  await new Promise((resolve) => setTimeout(resolve, 45))
  assert.equal(manager.stats().retainedEntries, 0)
  manager.openStream('stream_ttl_2', fixture.meta, 'token', 'client-1')
  const refetched = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_ttl_2', {
    headers: { Range: 'bytes=0-1000' }
  }), 'client-1')
  await readAll(refetched)
  assert.ok(fixture.calls.length > before)
  manager.closeStream('stream_ttl_2', 'client-1')
  assert.equal(manager.clearRetained('room-1'), 1)
  assert.equal(manager.stats().retainedEntries, 0)
})

test('a cross-origin attachment origin is used for native shell streaming', async () => {
  const fixture = await makeFixture(20_000)
  const urls = []
  const manager = createMediaStreamManager({
    fetchImpl: async (url, init) => {
      urls.push(String(url))
      return fixture.fetchImpl(url, init)
    },
    readToken: async () => 'token'
  })
  manager.openStream('stream_crossorigin', {
    ...fixture.meta,
    origin: 'https://wake.atoll.chat'
  }, 'session-token', 'client-1')
  const response = await manager.handleRequest(new Request('https://localhost/__atoll-media/stream_crossorigin', {
    headers: { Range: 'bytes=0-99' }
  }), 'client-1')
  assert.equal(response.status, 206)
  assert.deepEqual([...(await readAll(response))], [...fixture.plaintext.slice(0, 100)])
  assert.ok(urls.every((url) => url.startsWith('https://wake.atoll.chat/api/v1/attachments/')))
})

test('a full-response 200 without Content-Range is still sliced for the requested range', async () => {
  const fixture = await makeFixture(36_000)
  const fullOnlyFetch = async () => new Response(fixture.ciphertext, { status: 200 })
  const manager = createMediaStreamManager({
    fetchImpl: fullOnlyFetch,
    readToken: async () => 'token'
  })
  manager.openStream('stream_abcdefgh', fixture.meta, 'session-token', 'client-1')
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_abcdefgh', {
    headers: { Range: 'bytes=16000-33000' }
  }), 'client-1')
  assert.equal(response.status, 206)
  const body = await readAll(response)
  assert.deepEqual([...body], [...fixture.plaintext.slice(16000, 33001)])
})

test('invalid and unsatisfiable ranges return 416 with total size', async () => {
  const { manager, calls, plaintext } = await createHarness()
  for (const header of ['bytes=999999-', 'bytes=0-1,4-5', 'items=0-1']) {
    const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_12345678', {
      headers: { Range: header }
    }), 'client-1')
    assert.equal(response.status, 416)
    assert.equal(response.headers.get('content-range'), `bytes */${plaintext.byteLength}`)
  }
  assert.equal(calls.length, 0)
})

test('HEAD and open-ended requests return headers without fetching media', async () => {
  const { manager, calls, plaintext } = await createHarness()
  const head = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_12345678', {
    method: 'HEAD',
    headers: { Range: 'bytes=10-20' }
  }), 'client-1')
  assert.equal(head.status, 206)
  assert.equal(head.headers.get('content-length'), '11')
  assert.equal(head.headers.get('content-range'), `bytes 10-20/${plaintext.byteLength}`)
  assert.equal(await head.text(), '')
  assert.equal(calls.length, 0)

  const unknown = await manager.handleRequest(new Request('https://app.test/__atoll-media/unknown_stream', {
    headers: { Range: 'bytes=0-1' }
  }), 'client-1')
  assert.equal(unknown.status, 404)
})

test('closing or expiring a stream drops keys and caches and aborts active fetches', async () => {
  let clock = 1000
  const { manager, calls } = await createHarness({ now: () => clock, idleMs: 100 })
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_12345678', {
    headers: { Range: 'bytes=0-100' }
  }), 'client-1')
  await readAll(response)
  assert.ok(calls[0].signal instanceof AbortSignal)
  assert.equal(manager.closeStream('stream_12345678', 'client-1'), true)
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(manager.stats().streams, 0)
  assert.equal(manager.stats().chunks, 0)

  manager.openStream('stream_zzzzzzzz', (await makeFixture()).meta, 'session-token', 'client-1')
  assert.equal(manager.stats().streams, 1)
  clock += 500
  const expired = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_zzzzzzzz', {
    headers: { Range: 'bytes=0-1' }
  }), 'client-1')
  assert.equal(expired.status, 404)
})

test('a key/context mismatch fails decryption instead of serving plaintext', async () => {
  const fixture = await makeFixture(20_000)
  const manager = createMediaStreamManager({
    fetchImpl: fixture.fetchImpl,
    readToken: async () => 'token'
  })
  manager.openStream('stream_badcontext', {
    ...fixture.meta,
    roomId: 'other-room'
  }, 'session-token', 'client-1')
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_badcontext', {
    headers: { Range: 'bytes=0-100' }
  }), 'client-1')
  assert.equal(response.status, 206)
  await assert.rejects(() => response.arrayBuffer(), /commitment verification failed/i)
})

test('missing session token falls back to the worker secure-storage reader', async () => {
  const fixture = await makeFixture(20_000)
  let reads = 0
  const manager = createMediaStreamManager({
    fetchImpl: fixture.fetchImpl,
    readToken: async () => {
      reads += 1
      return 'stored-token'
    }
  })
  manager.openStream('stream_notoken', fixture.meta, null, 'client-1')
  const response = await manager.handleRequest(new Request('https://app.test/__atoll-media/stream_notoken', {
    headers: { Range: 'bytes=0-100' }
  }), 'client-1')
  const body = await readAll(response)
  assert.equal(body.byteLength, 101)
  assert.equal(reads, 1)
  assert.equal(fixture.calls[0].authorization, 'Bearer stored-token')
})
