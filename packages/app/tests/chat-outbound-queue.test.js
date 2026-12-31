import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { decodeMessage } from '../src/lib/chat/message-envelope.js'
import { createNodeDriver } from './helpers/sqlite.js'

const plaintextCrypto = () => ({
  mls: () => ({
    hasGroup: () => true,
    decryptMessage: async (_roomId, wire) => ({ plaintext: String(wire) }),
    encryptMessage: async (_roomId, text) => ({ ciphertext: text, epoch: 1 })
  }),
  mlsSync: {
    ensureKeyPackages: async () => {},
    pollWelcomes: async () => [],
    restoreRoomGroup: async () => false,
    createRoomGroup: async () => false
  }
})

const processAttachment = async (file, opts = {}) => {
  opts.onProgress?.({ percent: 50, stage: 'uploading' })
  return {
    blob: file,
    mimeType: file.type || 'application/octet-stream',
    thumbnail: null,
    width: null,
    height: null,
    duration: null,
    quality: 'original'
  }
}

const waitFor = async (condition, timeoutMs = 3000) => {
  const started = Date.now()
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const createHarness = async (database = null) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-queue', { driver: createNodeDriver(database ?? undefined) })
  const cryptoApi = (await cryptoPlugin.client.context(testContext({})))(testContext({}))
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-queue' }) },
    storage
  }))
  const chatContext = {
    auth: { session: () => ({ user_id: 'u-queue' }) },
    storage,
    crypto: plaintextCrypto(),
    outbox,
    media: { processAttachment },
    settings: { get: () => null },
    preferences: { get: () => null, set: () => {}, delete: () => {}, keys: () => [] },
    i18n: { t: (key) => key }
  }
  const chatFactory = await chatPlugin.client.context(testContext({}))
  const chat = chatFactory(testContext(chatContext))
  return {
    chat,
    chatFactory,
    chatContext,
    db,
    outbox,
    close: async () => {
      await storage.close('u-queue')
    }
  }
}

const createRoom = async (harness, name) => {
  const room = await harness.chat.createRoom(name)
  await harness.db.driver.run('UPDATE rooms SET server_room = 1 WHERE room_id = ?', [room.id])
  return room
}

const fakeResponse = ({ ok = true, status = 200, body = {} } = {}) => ({
  ok,
  status,
  json: async () => body
})

const photoFile = (name = 'photo.png') => new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'image/png' })

test('queue shows an upload bubble before upload finishes and keeps FIFO order', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let releaseUpload
  const uploadGate = new Promise((resolve) => { releaseUpload = resolve })
  let uploadStartedResolve
  const uploadStarted = new Promise((resolve) => { uploadStartedResolve = resolve })
  const posts = []
  const uploads = []
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploads.push(path)
      uploadStartedResolve()
      await uploadGate
      return fakeResponse({ status: 201, body: { id: 'att-1' } })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      posts.push(decodeMessage(body.ciphertext))
      return fakeResponse({
        status: 201,
        body: { message_id: `server-msg-${posts.length}`, epoch: 1, seq: posts.length }
      })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Queue Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)

    const first = await harness.chat.enqueueMessage(room.id, 'photo caption', {
      localSend: true,
      pendingAttachments: [{
        key: 'pending-photo',
        name: 'photo.png',
        mimeType: 'image/png',
        size: 4,
        file: photoFile(),
        previewUrl: 'blob:photo'
      }]
    })
    const second = await harness.chat.enqueueMessage(room.id, 'after photo', { localSend: true })

    await uploadStarted
    // Both bubbles are local immediately and the second send is queued behind
    // the first upload instead of overtaking it.
    const duringUpload = await harness.chat.listMessages(room.id)
    assert.deepEqual(duringUpload.map((message) => message.plaintext), ['photo caption', 'after photo'])
    assert.equal(duringUpload[0].id, first.id)
    assert.equal(duringUpload[0].attachments[0].pending, true)
    assert.equal(duringUpload[0].attachments[0].previewUrl, 'blob:photo')
    assert.equal(duringUpload[1].id, second.id)
    assert.equal(posts.length, 0)

    releaseUpload()
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(async () => {
      const list = await harness.chat.listMessages(room.id)
      return list.length === 2 && list.every((message) => message.sendState === 'sent')
    })
    assert.deepEqual(posts.map((post) => post.text), ['photo caption', 'after photo'])
    assert.deepEqual(posts[0].attachments.map((attachment) => attachment.id), ['att-1'])
    assert.equal(uploads.length, 1)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('permanent failure passes later messages, and retry reuses the uploaded attachment at the tail', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let failFirst = true
  let uploadCount = 0
  const messagePosts = []
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploadCount += 1
      return fakeResponse({ status: 201, body: { id: `att-${uploadCount}` } })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      const decoded = decodeMessage(body.ciphertext)
      messagePosts.push({ text: decoded.text, failed: false })
      if (decoded.text === 'first' && failFirst) {
        failFirst = false
        messagePosts.at(-1).failed = true
        return fakeResponse({ ok: false, status: 400, body: { error: 'bad request' } })
      }
      return fakeResponse({
        status: 201,
        body: { message_id: `server-${messagePosts.length}`, epoch: 1, seq: messagePosts.length }
      })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Retry Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)

    const first = await harness.chat.enqueueMessage(room.id, 'first', {
      localSend: true,
      pendingAttachments: [{
        key: 'photo',
        name: 'photo.png',
        mimeType: 'image/png',
        size: 4,
        file: photoFile()
      }]
    })
    await waitFor(() => harness.outbox.get(first.id)?.state === 'failed')
    assert.equal(harness.chat.outboundInfo(first.id).state, 'failed')
    assert.match(harness.chat.outboundInfo(first.id).error, /400/)

    const second = await harness.chat.enqueueMessage(room.id, 'second', { localSend: true })
    await waitFor(() => harness.outbox.get(second.id) === null)

    const retried = await harness.chat.retrySend(first.id)
    assert.equal(retried, true)
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(async () => {
      const list = await harness.chat.listMessages(room.id)
      return list.length === 2 && list.every((message) => message.sendState === 'sent')
    })

    assert.deepEqual(messagePosts.map((post) => post.text), ['first', 'second', 'first'])
    assert.equal(messagePosts.filter((post) => post.failed).length, 1)
    assert.equal(uploadCount, 1, 'retry reuses the attachment uploaded before the failed POST')
    const list = await harness.chat.listMessages(room.id)
    assert.deepEqual(list.map((message) => message.plaintext), ['second', 'first'])
    assert.equal(list[1].attachments[0].id, 'att-1')
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('discarding a pending upload removes the bubble and stops the upload', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let aborted = false
  let startedResolve
  const started = new Promise((resolve) => { startedResolve = resolve })
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      startedResolve()
      return new Promise((_resolve, reject) => {
        const onAbort = () => {
          aborted = true
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (options.signal?.aborted) onAbort()
        else options.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      throw new Error('discarded messages must never be posted')
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Discard Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)

    const pending = await harness.chat.enqueueMessage(room.id, 'discard me', {
      localSend: true,
      pendingAttachments: [{
        key: 'photo',
        name: 'photo.png',
        mimeType: 'image/png',
        size: 4,
        file: photoFile()
      }]
    })
    await started
    await waitFor(async () => (await harness.chat.listMessages(room.id)).length === 1)
    const removed = await harness.chat.discardSend(pending.id)
    assert.equal(removed, true)
    await waitFor(() => aborted)
    assert.equal(harness.outbox.pending(), 0)
    assert.deepEqual(await harness.chat.listMessages(room.id), [])
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('restarting restores queued messages and fails interrupted uploads with a re-add hint', async () => {
  const sharedDb = new DatabaseSync(':memory:')
  const first = await createHarness(sharedDb)
  const originalFetch = globalThis.fetch
  const controller = new AbortController()
  let uploadStartedResolve
  const uploadStarted = new Promise((resolve) => { uploadStartedResolve = resolve })
  let uploadAbortedResolve
  const uploadAborted = new Promise((resolve) => { uploadAbortedResolve = resolve })
  try {
    const room = await createRoom(first, 'Restart Room')
    // Always persist the local row immediately when enqueued, even before the
    // queue worker can start uploading its attachment.
    const interrupted = await first.chat.enqueueMessage(room.id, 'interrupted', {
      localSend: true,
      pendingAttachments: [{
        key: 'lost',
        name: 'lost.png',
        mimeType: 'image/png',
        size: 4,
        file: photoFile('lost.png')
      }]
    })
    globalThis.fetch = async (url, options = {}) => {
      if (String(url).endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
      if (String(url).endsWith('/attachments') && options.method === 'POST') {
        uploadStartedResolve()
        return new Promise((_resolve, reject) => {
          const fail = () => {
            uploadAbortedResolve()
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (options.signal?.aborted) fail()
          else options.signal?.addEventListener('abort', fail, { once: true })
        })
      }
      return fakeResponse()
    }
    setSessionToken('token')
    first.chat.startOutbound(controller.signal)
    await first.chat.enqueueMessage(room.id, 'queued text', { localSend: true })
    await waitFor(() => first.outbox.list(room.id).length >= 2)
    await first.outbox.settled()
    // Wait until the upload request is actually in flight and rejects on the
    // abort; otherwise the detached upload can finish after this test and call
    // the next test's mocked fetch.
    await uploadStarted
    controller.abort()
    await uploadAborted
    const savedRows = await first.db.repos.outbox.all()
    assert.ok(savedRows.length >= 2)
    assert.ok(savedRows.some((row) => row.state === 'preparing' || row.state === 'sending'))

    // Fresh session over the same SQLite database: the text goes out, while
    // the interrupted upload becomes a visible permanent failure.
    const second = await createHarness(sharedDb)
    const posts = []
    globalThis.fetch = async (url, options = {}) => {
      const path = String(url)
      if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
      if (path.endsWith('/messages') && options.method === 'POST') {
        const decoded = decodeMessage(JSON.parse(options.body).ciphertext)
        posts.push(decoded.text)
        return fakeResponse({
          status: 201,
          body: { message_id: `srv-${posts.length}`, epoch: 1, seq: posts.length }
        })
      }
      return fakeResponse()
    }
    const restarted = new AbortController()
    second.chat.startOutbound(restarted.signal)
    await waitFor(() => posts.includes('queued text'))
    await waitFor(() => second.outbox.get(interrupted.id)?.state === 'failed')
    assert.match(second.outbox.get(interrupted.id).lastError, /re-add .*attachment/i)
    restarted.abort()
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    try { sharedDb.close() } catch {}
  }
})

test('local rooms settle queued sends locally without network dispatch', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = async () => {
    fetchCalls += 1
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await harness.chat.createRoom('Local Queue Room')
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'local hello', { localSend: true })
    await waitFor(() => harness.outbox.pending() === 0)
    await harness.outbox.settled()
    await waitFor(async () => {
      const [message] = await harness.chat.listMessages(room.id)
      return message?.sendState === 'sent'
    })
    const messages = await harness.chat.listMessages(room.id)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].id, sent.id)
    assert.equal(messages[0].plaintext, 'local hello')
    assert.equal(messages[0].sendState, 'sent')
    assert.equal(fetchCalls, 0)
  } finally {
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('partial upload failure reuses the uploaded file and only re-uploads the missing one', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let uploadCount = 0
  let failSecond = true
  const uploads = []
  const messagePosts = []
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploadCount += 1
      uploads.push(uploadCount)
      if (uploadCount === 2 && failSecond) {
        failSecond = false
        return fakeResponse({ ok: false, status: 400, body: { error: 'second rejected' } })
      }
      return fakeResponse({ status: 201, body: { id: `att-${uploadCount}` } })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      const decoded = decodeMessage(body.ciphertext)
      messagePosts.push(decoded)
      return fakeResponse({
        status: 201,
        body: { message_id: `srv-partial-${messagePosts.length}`, epoch: 1, seq: messagePosts.length }
      })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Partial Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'two files', {
      localSend: true,
      pendingAttachments: [
        { key: 'one', name: 'first.png', mimeType: 'image/png', size: 4, file: photoFile('first.png') },
        { key: 'two', name: 'second.png', mimeType: 'image/png', size: 4, file: photoFile('second.png') }
      ]
    })
    await waitFor(() => harness.outbox.get(sent.id)?.state === 'failed')
    assert.equal(uploadCount, 2)
    const failedEntry = harness.outbox.get(sent.id)
    assert.equal(failedEntry.payload.pendingAttachments[0].meta.id, 'att-1')
    assert.equal(failedEntry.payload.pendingAttachments[1].meta, undefined)
    const [failedMessage] = await harness.chat.listMessages(room.id)
    assert.equal(failedMessage.attachments.length, 2)
    assert.equal(failedMessage.attachments[0].id, 'att-1')
    assert.notEqual(failedMessage.attachments[0].pending, true)
    assert.equal(failedMessage.attachments[1].pending, true)

    assert.equal(await harness.chat.retrySend(sent.id), true)
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(async () => {
      const [message] = await harness.chat.listMessages(room.id)
      return message?.sendState === 'sent'
    })
    assert.equal(uploads.length, 3, 'first file uploaded once, missing file retried once')
    assert.equal(messagePosts[0].attachments.length, 2)
    assert.deepEqual(messagePosts[0].attachments.map((attachment) => attachment.id), ['att-1', 'att-3'])
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

const waitForImmediate = async (condition, timeoutMs = 2000) => {
  const started = Date.now()
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setImmediate(resolve))
  }
}

test('discarding during the final POST aborts it and deletes a late server acceptance', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let postStartedResolve
  const postStarted = new Promise((resolve) => { postStartedResolve = resolve })
  let releasePost
  const postGate = new Promise((resolve) => { releasePost = resolve })
  let postSignal = null
  let lateDeletes = 0
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    const method = options.method ?? 'GET'
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/messages') && method === 'POST') {
      postSignal = options.signal
      postStartedResolve()
      await postGate
      return fakeResponse({
        status: 201,
        body: { message_id: 'late-server-message', epoch: 1, seq: 1 }
      })
    }
    if (path.includes('/messages/late-server-message') && method === 'DELETE') {
      lateDeletes += 1
      return fakeResponse({ status: 204 })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Discard POST Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'discard mid-post', { localSend: true })
    await postStarted
    assert.ok(postSignal, 'message POST received an abort signal')

    assert.equal(await harness.chat.discardSend(sent.id), true)
    assert.equal(postSignal.aborted, true, 'discard aborted the in-flight POST')
    assert.deepEqual(await harness.chat.listMessages(room.id), [])
    releasePost()

    await waitForImmediate(() => lateDeletes === 1)
    assert.equal(harness.outbox.pending(), 0)
    assert.deepEqual(await harness.chat.listMessages(room.id), [])
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('stalled message POST times out as transient reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let postSignal = null
  let postStartedResolve
  const postStarted = new Promise((resolve) => { postStartedResolve = resolve })
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/messages') && options.method === 'POST') {
      postSignal = options.signal
      postStartedResolve()
      return new Promise((_resolve, reject) => {
        const fail = () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (options.signal?.aborted) fail()
        else options.signal?.addEventListener('abort', fail, { once: true })
      })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Timeout Send Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'slow post', { localSend: true })
    await postStarted
    t.mock.timers.tick(14_999)
    await waitForImmediate(() => harness.outbox.get(sent.id)?.state === 'sending')
    t.mock.timers.tick(1)
    await waitForImmediate(() => harness.outbox.get(sent.id)?.state === 'reconnecting')
    const entry = harness.outbox.get(sent.id)
    assert.equal(entry.attemptCount, 1)
    assert.match(entry.lastError, /timed out/i)
    assert.equal(postSignal?.aborted, true)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('stalled attachment upload times out as transient reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let uploadSignal = null
  let uploadStartedResolve
  const uploadStarted = new Promise((resolve) => { uploadStartedResolve = resolve })
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploadSignal = options.signal
      uploadStartedResolve()
      return new Promise((_resolve, reject) => {
        const fail = () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (options.signal?.aborted) fail()
        else options.signal?.addEventListener('abort', fail, { once: true })
      })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Timeout Upload Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'slow upload', {
      localSend: true,
      pendingAttachments: [{
        key: 'photo',
        name: 'photo.png',
        mimeType: 'image/png',
        size: 4,
        file: photoFile()
      }]
    })
    await uploadStarted
    t.mock.timers.tick(29_999)
    await waitForImmediate(() => harness.outbox.get(sent.id)?.state === 'preparing')
    t.mock.timers.tick(1)
    await waitForImmediate(() => harness.outbox.get(sent.id)?.state === 'reconnecting')
    const entry = harness.outbox.get(sent.id)
    assert.equal(entry.attemptCount, 1)
    assert.match(entry.lastError, /timed out/i)
    assert.equal(uploadSignal?.aborted, true)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('interrupted partial upload preserves uploaded tiles and marks retry non-retryable', async () => {
  const sharedDb = new DatabaseSync(':memory:')
  const first = await createHarness(sharedDb)
  const originalFetch = globalThis.fetch
  const controller = new AbortController()
  let uploadCount = 0
  let secondStartedResolve
  const secondStarted = new Promise((resolve) => { secondStartedResolve = resolve })
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploadCount += 1
      if (uploadCount === 1) {
        return fakeResponse({ status: 201, body: { id: 'att-keep' } })
      }
      if (uploadCount === 2) {
        secondStartedResolve()
        return new Promise((_resolve, reject) => {
          const fail = () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (options.signal?.aborted) fail()
          else options.signal?.addEventListener('abort', fail, { once: true })
        })
      }
    }
    return fakeResponse({ body: { keys: [] } })
  }
  try {
    const room = await createRoom(first, 'Partial Restore Room')
    setSessionToken('token')
    first.chat.startOutbound(controller.signal)
    const sent = await first.chat.enqueueMessage(room.id, 'two partial files', {
      localSend: true,
      pendingAttachments: [
        { key: 'keep', name: 'keep.png', mimeType: 'image/png', size: 4, file: photoFile('keep.png') },
        { key: 'lost', name: 'lost.png', mimeType: 'image/png', size: 4, file: photoFile('lost.png') }
      ]
    })
    await secondStarted
    controller.abort()
    await new Promise((resolve) => setImmediate(resolve))

    const second = await createHarness(sharedDb)
    globalThis.fetch = async () => {
      throw new Error('restored partial upload must not call the network')
    }
    const restarted = new AbortController()
    second.chat.startOutbound(restarted.signal)
    await waitFor(() => second.outbox.get(sent.id)?.state === 'failed')
    assert.match(second.outbox.get(sent.id).lastError, /re-add .*attachment/i)
    assert.equal(second.chat.outboundInfo(sent.id).retryable, false)
    assert.equal(second.chat.outboundInfo(sent.id).partialRecoverable, true)
    const [message] = await second.chat.listMessages(room.id)
    assert.equal(message.attachments[0].id, 'att-keep')
    assert.notEqual(message.attachments[0].pending, true)
    assert.equal(message.attachments[1].pending, true)
    assert.equal(message.attachments[1].name, 'lost.png')

    const posts = []
    globalThis.fetch = async (url, options = {}) => {
      const path = String(url)
      if (path.endsWith('/attachments')) throw new Error('uploaded attachment must not be re-uploaded')
      if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
      if (path.endsWith('/messages') && options.method === 'POST') {
        const body = JSON.parse(options.body)
        posts.push(body)
        return fakeResponse({
          status: 201,
          body: { message_id: 'srv-partial-recovered', epoch: 1, seq: 1 }
        })
      }
      return fakeResponse()
    }
    assert.equal(await second.chat.retrySendWithoutMissingAttachments(sent.id), true)
    await waitFor(() => second.outbox.pending() === 0)
    await waitFor(async () => {
      const [current] = await second.chat.listMessages(room.id)
      return current?.id === 'srv-partial-recovered' && current?.sendState === 'sent'
    })
    assert.equal(posts.length, 1)
    assert.equal(posts[0].client_message_id, sent.id)
    assert.deepEqual(decodeMessage(posts[0].ciphertext).attachments.map((item) => item.id), ['att-keep'])
    const [recovered] = await second.chat.listMessages(room.id)
    assert.deepEqual(recovered.attachments.map((item) => item.id), ['att-keep'])
    assert.equal(second.chat.outboundInfo(sent.id).state, null)
    restarted.abort()
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    try { sharedDb.close() } catch {}
  }
})

test('partial recovery is unavailable when nothing remains to send', async () => {
  const sharedDb = new DatabaseSync(':memory:')
  const first = await createHarness(sharedDb)
  const originalFetch = globalThis.fetch
  const controller = new AbortController()
  let startedResolve
  const started = new Promise((resolve) => { startedResolve = resolve })
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/attachments') && options.method === 'POST') {
      startedResolve()
      return new Promise((_resolve, reject) => {
        const fail = () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (options.signal?.aborted) fail()
        else options.signal?.addEventListener('abort', fail, { once: true })
      })
    }
    return fakeResponse({ body: { keys: [] } })
  }
  try {
    const room = await createRoom(first, 'No Recovery Room')
    setSessionToken('token')
    first.chat.startOutbound(controller.signal)
    const sent = await first.chat.enqueueMessage(room.id, '', {
      localSend: true,
      pendingAttachments: [
        { key: 'only', name: 'only.png', mimeType: 'image/png', size: 4, file: photoFile('only.png') }
      ]
    })
    await started
    controller.abort()
    await new Promise((resolve) => setImmediate(resolve))

    const second = await createHarness(sharedDb)
    const restarted = new AbortController()
    second.chat.startOutbound(restarted.signal)
    await waitFor(() => second.outbox.get(sent.id)?.state === 'failed')
    assert.equal(second.chat.outboundInfo(sent.id).retryable, false)
    assert.equal(second.chat.outboundInfo(sent.id).partialRecoverable, false)
    assert.equal(await second.chat.retrySendWithoutMissingAttachments(sent.id), false)
    assert.equal(second.outbox.get(sent.id).state, 'failed')
    restarted.abort()
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    try { sharedDb.close() } catch {}
  }
})

test('room outbound state reports highest-priority pending state', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let messageAttempt = 0
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/messages') && options.method === 'POST') {
      messageAttempt += 1
      if (messageAttempt === 1) {
        return fakeResponse({ ok: false, status: 400, body: { error: 'rejected' } })
      }
      return fakeResponse({ ok: false, status: 503, body: { error: 'offline' } })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Room State Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const failed = await harness.chat.enqueueMessage(room.id, 'fails permanently', { localSend: true })
    await waitFor(() => harness.outbox.get(failed.id)?.state === 'failed')
    assert.equal(harness.chat.outboundRoomState(room.id), 'failed')

    const reconnecting = await harness.chat.enqueueMessage(room.id, 'retries', { localSend: true })
    await waitFor(() => harness.outbox.get(reconnecting.id)?.state === 'reconnecting')
    assert.equal(harness.chat.outboundRoomState(room.id), 'failed')

    await harness.chat.discardSend(failed.id)
    assert.equal(harness.chat.outboundRoomState(room.id), 'reconnecting')
    await harness.chat.discardSend(reconnecting.id)
    assert.equal(harness.chat.outboundRoomState(room.id), null)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('one outbox event bridge is registered across component chat contexts', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    return fakeResponse({ status: 201, body: { message_id: 'srv-shared', epoch: 1, seq: 1 } })
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Shared Bridge Room')
    setSessionToken('token')
    // A second component context shares the same plugin phase-1 state.
    harness.chatFactory({ ...harness.chatContext })
    const sendStateWrites = new Map()
    const originalRun = harness.db.driver.run
    harness.db.driver.run = async (sql, params = []) => {
      if (/UPDATE messages SET send_state = \?/.test(sql)) {
        sendStateWrites.set(params[0], (sendStateWrites.get(params[0]) || 0) + 1)
      }
      return originalRun.call(harness.db.driver, sql, params)
    }
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'shared bridge', { localSend: true })
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(async () => (await harness.chat.listMessages(room.id))[0]?.sendState === 'sent')
    assert.ok(sent.id)
    assert.equal(sendStateWrites.get('queued'), 1, 'queued state written once')
    assert.equal(sendStateWrites.get('preparing'), undefined)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('timeout ignores late response and retry reuses the same client_message_id', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  const posts = []
  let deleteCount = 0
  let releaseFirst
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.includes('/messages/') && options.method === 'DELETE') {
      deleteCount += 1
      return fakeResponse({ status: 204 })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      posts.push(JSON.parse(options.body))
      if (posts.length === 1) {
        await firstGate
        return fakeResponse({
          status: 201,
          body: { message_id: 'srv-late-timeout', epoch: 1, seq: 1 }
        })
      }
      return fakeResponse({
        status: 201,
        body: { message_id: 'srv-late-timeout', epoch: 1, seq: 1 }
      })
    }
    return fakeResponse()
  }
  const controller = new AbortController()
  try {
    const room = await createRoom(harness, 'Timeout Retry Room')
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const sent = await harness.chat.enqueueMessage(room.id, 'timeout retry', { localSend: true })
    assert.match(sent.id, /^msg-[0-9a-f-]{36}$/i)
    await waitForImmediate(() => posts.length === 1)
    assert.equal(posts[0].client_message_id, sent.id)

    t.mock.timers.tick(15_000)
    await waitForImmediate(() => harness.outbox.get(sent.id)?.state === 'reconnecting')

    // A late success from the timed-out attempt must be ignored, not deleted
    // and not promoted; the retry reconciles with the idempotent server row.
    releaseFirst()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(deleteCount, 0)
    const afterLate = await harness.chat.listMessages(room.id)
    assert.equal(afterLate[0].id, sent.id)
    assert.notEqual(afterLate[0].sendState, 'sent')

    t.mock.timers.tick(2_000)
    await waitForImmediate(() => posts.length === 2)
    assert.equal(posts[1].client_message_id, sent.id)
    await waitForImmediate(() => harness.outbox.pending() === 0)
    await waitForImmediate(async () => {
      const [message] = await harness.chat.listMessages(room.id)
      return message?.id === 'srv-late-timeout' && message?.sendState === 'sent'
    })
    assert.equal(deleteCount, 0)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.close()
  }
})

test('generated local message ids are UUID-based and unique', async () => {
  const harness = await createHarness()
  try {
    const room = await harness.chat.createRoom('Local IDs Room')
    const first = await harness.chat.enqueueMessage(room.id, 'one', { localSend: true })
    const second = await harness.chat.enqueueMessage(room.id, 'two', { localSend: true })
    const uuidPattern = /^msg-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    assert.match(first.id, uuidPattern)
    assert.match(second.id, uuidPattern)
    assert.notEqual(first.id, second.id)
  } finally {
    await harness.close()
  }
})
