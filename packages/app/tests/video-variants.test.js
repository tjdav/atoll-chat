import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { decodeMessage, encodeMessage } from '../src/lib/chat/message-envelope.js'
import { createNodeDriver } from './helpers/sqlite.js'

const b64urlText = (text) => Buffer.from(text, 'utf8').toString('base64url')

const fakeResponse = ({ ok = true, status = 200, body = {} } = {}) => ({
  ok,
  status,
  json: async () => body
})

const waitFor = async (condition, timeoutMs = 3000) => {
  const started = Date.now()
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const variant = (preset, size) => ({
  preset,
  serverAttachmentId: `srv-${preset}`,
  inputKey: `key-${preset}`,
  size,
  originalPlaintextSize: size,
  paddedSize: 65536,
  encryptedSize: 66000,
  mimeType: 'video/mp4',
  encrypted: true
})

const createHarness = async ({ processAttachment, transcodeVideo } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-video', { driver: createNodeDriver() })
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-video' }) },
    storage
  }))
  const socketHandlers = new Map()
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    subscribeRoom: () => {},
    subscribeUser: () => {},
    connect: () => {},
    trigger: () => {}
  }
  const mls = {
    hasGroup: () => true,
    encryptMessage: async (_roomId, text) => ({ ciphertext: b64urlText(text), epoch: 1 }),
    decryptMessage: async (_roomId, wire) => ({
      plaintext: Buffer.from(String(wire), 'base64url').toString('utf8')
    }),
    generateKeyPackage: async () => ({}),
    exportGroupState: () => null
  }
  const media = {
    processAttachment: processAttachment ?? (async (file) => ({
      category: 'video',
      blob: file,
      mimeType: 'video/mp4',
      thumbnail: null,
      width: 1920,
      height: 1080,
      duration: 10,
      quality: 'transcoded',
      videoCodec: 'avc',
      audioCodec: 'aac',
      retainedOriginal: false,
      fallbackAvailable: false
    })),
    transcodeVideo: transcodeVideo ?? (async (_file, preset) => ({
      blob: new Blob([new Uint8Array(preset === 'balanced' ? 140 : 90)], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      videoCodec: 'avc',
      audioCodec: 'aac',
      width: preset === 'balanced' ? 1280 : 852,
      height: preset === 'balanced' ? 720 : 480
    }))
  }
  const chatContext = {
    auth: {
      session: () => ({ user_id: 'u-video' }),
      boot: async () => ({ user_id: 'u-video' }),
      loadAvatar: async () => ''
    },
    storage,
    socket,
    crypto: {
      mls: () => mls,
      mlsSync: {
        ensureKeyPackages: async () => ({}),
        pollWelcomes: async () => [],
        restoreRoomGroup: async () => true,
        processPendingRemoves: async () => {},
        createRoomGroup: async () => {}
      }
    },
    outbox,
    media,
    settings: { get: (key) => (key === 'transcodeQuality' ? 'high' : null), subscribe: () => () => {} },
    preferences: { get: () => null, set: () => {}, delete: () => {}, keys: () => [], subscribe: () => () => {} },
    capabilities: { get: async () => ({}) },
    notificationRouter: { show: () => {}, route: () => ({}) },
    i18n: { t: (key) => key },
    router: { getRoute: () => ({}), subscribe: () => () => {} }
  }
  const chatFactory = await chatPlugin.client.context(testContext({}))
  const chat = chatFactory(testContext(chatContext))
  return { chat, db, storage, outbox, socketHandlers, chatContext }
}

test('background video variants encode, upload, persist and publish silent updates', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  const originalConnection = Object.getOwnPropertyDescriptor(globalThis.navigator, 'connection')
  const uploads = []
  const posts = []
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploads.push(path)
      return fakeResponse({ status: 201, body: { id: `att-${uploads.length}` } })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      const decoded = decodeMessage(Buffer.from(body.ciphertext, 'base64url').toString('utf8'))
      posts.push({ silent: body.silent === true, decoded })
      return fakeResponse({
        status: 201,
        body: { message_id: `server-msg-${posts.length}`, epoch: 1, seq: posts.length }
      })
    }
    return fakeResponse()
  }
  Object.defineProperty(globalThis.navigator, 'connection', {
    configurable: true,
    value: { type: 'wifi', effectiveType: '4g', downlink: 20, saveData: false }
  })
  const controller = new AbortController()
  try {
    const room = await harness.chat.createRoom('Video Variants')
    await harness.db.driver.run('UPDATE rooms SET server_room = 1 WHERE room_id = ?', [room.id])
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const file = new File([new Uint8Array(200)], 'clip.mp4', { type: 'video/mp4' })
    await harness.chat.enqueueMessage(room.id, '', {
      localSend: true,
      pendingAttachments: [{ key: 'video-1', name: 'clip.mp4', mimeType: 'video/mp4', size: file.size, file, preset: 'high' }]
    })
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(async () => {
      const duplicates = await harness.db.repos.attachments.get('att-1')
      if (!duplicates?.variants) return false
      const status = harness.chat.videoVariantStatus('att-1')
      return status?.state === 'done' && posts.length >= 3
    })
    assert.equal(uploads.length, 3)
    assert.equal(posts[0].silent, false)
    assert.equal(posts[0].decoded.attachments[0].id, 'att-1')
    assert.equal(posts[0].decoded.attachments[0].videoPreset, 'high')
    assert.equal(posts[0].decoded.attachments[0].videoCodec, 'avc')
    assert.equal(posts[0].decoded.attachments[0].audioCodec, 'aac')
    assert.equal(posts[0].decoded.attachments[0].variants, undefined)
    const silent = posts.filter((entry) => entry.silent)
    assert.equal(silent.length, 2)
    assert.ok(silent.every((entry) => entry.decoded.text === ''))
    assert.deepEqual(silent[0].decoded.attachmentVariants.variants.map((entry) => entry.preset), ['balanced'])
    assert.deepEqual(silent[1].decoded.attachmentVariants.variants.map((entry) => entry.preset), ['balanced', 'small'])
    const row = await harness.db.repos.attachments.get('att-1')
    assert.deepEqual(JSON.parse(row.variants).map((entry) => entry.preset), ['balanced', 'small'])
    assert.equal(row.video_preset, 'high')
    assert.equal(row.video_codec, 'avc')
    assert.equal(row.audio_codec, 'aac')
    const firstVariant = JSON.parse(row.variants)[0]
    assert.equal(firstVariant.videoCodec, 'avc')
    assert.equal(firstVariant.audioCodec, 'aac')
    const messages = await harness.chat.listMessages(room.id)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].plaintext, '')
  } finally {
    if (originalConnection) Object.defineProperty(globalThis.navigator, 'connection', originalConnection)
    else delete globalThis.navigator.connection
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.storage.close('u-video')
  }
})

test('incoming variant updates require the original attachment sender', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => fakeResponse({ body: { message_id: 'profile' } })
  const controller = new AbortController()
  try {
    await harness.db.repos.rooms.upsert({
      room_id: 'room-1',
      name: 'Room',
      created_at: 1000,
      updated_at: 1000,
      joined_at: 1000,
      server_room: 1
    })
    await harness.db.repos.messages.upsert({
      message_id: 'orig-msg',
      room_id: 'room-1',
      sender_id: 'u-original',
      sender_type: 'user',
      epoch: 1,
      seq: 1,
      content_type: 'application',
      ciphertext: new Uint8Array([1]),
      plaintext: 'clip',
      send_state: 'sent',
      created_at: 1000
    })
    await harness.db.repos.attachments.upsert({
      attachment_id: 'att-variant',
      message_id: 'orig-msg',
      room_id: 'room-1',
      file_id: 'srv-primary',
      file_size: 1000,
      padded_size: 65536,
      content_type: 'video/mp4',
      file_name: 'clip.mp4',
      video_preset: 'high',
      variants: null,
      created_at: 1000
    })
    harness.chat.startRealtime(controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const onMessage = harness.socketHandlers.get('message.new')
    assert.equal(typeof onMessage, 'function')
    await onMessage({
      id: 'variant-evil',
      room_id: 'room-1',
      sender_id: 'u-attacker',
      content_type: 'application',
      ciphertext: b64urlText(encodeMessage('', {
        attachmentVariants: { attachmentId: 'att-variant', variants: [variant('small', 500)] }
      })),
      epoch: 1,
      seq: 2,
      created_at: new Date().toISOString()
    })
    assert.equal((await harness.db.repos.attachments.get('att-variant')).variants, null)

    const events = []
    const previousDispatch = globalThis.dispatchEvent
    globalThis.dispatchEvent = (event) => {
      events.push(event.detail)
      return true
    }
    try {
      await onMessage({
        id: 'variant-ok',
        room_id: 'room-1',
        sender_id: 'u-original',
        content_type: 'application',
        ciphertext: b64urlText(encodeMessage('', {
          attachmentVariants: { attachmentId: 'att-variant', variants: [variant('small', 500)] }
        })),
        epoch: 1,
        seq: 3,
        created_at: new Date().toISOString()
      })
    } finally {
      if (previousDispatch) globalThis.dispatchEvent = previousDispatch
      else delete globalThis.dispatchEvent
    }
    const updated = await harness.db.repos.attachments.get('att-variant')
    assert.deepEqual(JSON.parse(updated.variants).map((entry) => entry.preset), ['small'])
    assert.ok(events.some((detail) => detail.attachmentId === 'att-variant' && detail.variants?.[0]?.preset === 'small'))
    const protocolRow = await harness.db.repos.messages.get('variant-ok')
    assert.equal(protocolRow.content_type, 'attachment-variants')
    const visible = await harness.chat.listMessages('room-1')
    assert.deepEqual(visible.map((message) => message.id), ['orig-msg'])

    const retainedRow = await harness.db.repos.attachments.get('att-variant')
    await harness.db.repos.attachments.upsert({
      ...retainedRow,
      video_preset: null,
      video_codec: 'avc',
      audio_codec: 'aac',
      variants: null
    })
    await onMessage({
      id: 'variant-retained',
      room_id: 'room-1',
      sender_id: 'u-original',
      content_type: 'application',
      ciphertext: b64urlText(encodeMessage('', {
        attachmentVariants: { attachmentId: 'att-variant', variants: [variant('balanced', 700)] }
      })),
      epoch: 1,
      seq: 4,
      created_at: new Date().toISOString()
    })
    assert.deepEqual(
      JSON.parse((await harness.db.repos.attachments.get('att-variant')).variants).map((entry) => entry.preset),
      ['balanced']
    )

    const legacyRow = await harness.db.repos.attachments.get('att-variant')
    await harness.db.repos.attachments.upsert({
      ...legacyRow,
      video_preset: null,
      video_codec: null,
      audio_codec: null,
      variants: null
    })
    await onMessage({
      id: 'variant-legacy',
      room_id: 'room-1',
      sender_id: 'u-original',
      content_type: 'application',
      ciphertext: b64urlText(encodeMessage('', {
        attachmentVariants: { attachmentId: 'att-variant', variants: [variant('high', 900)] }
      })),
      epoch: 1,
      seq: 5,
      created_at: new Date().toISOString()
    })
    assert.equal((await harness.db.repos.attachments.get('att-variant')).variants, null)
  } finally {
    controller.abort()
    setSessionToken(null)
    globalThis.fetch = originalFetch
    await harness.storage.close('u-video')
  }
})

test('video variants wait for an unmetered connection unless metered upload is enabled', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  const originalConnection = Object.getOwnPropertyDescriptor(globalThis.navigator, 'connection')
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const store = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, String(value)) }
    }
  })
  const uploads = []
  const posts = []
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploads.push(path)
      return fakeResponse({ status: 201, body: { id: `att-${uploads.length}` } })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      posts.push(body)
      return fakeResponse({
        status: 201,
        body: { message_id: `server-msg-${posts.length}`, epoch: 1, seq: posts.length }
      })
    }
    return fakeResponse()
  }
  Object.defineProperty(globalThis.navigator, 'connection', {
    configurable: true,
    value: { type: 'cellular', effectiveType: '4g', downlink: 20, saveData: false }
  })
  const controller = new AbortController()
  try {
    const room = await harness.chat.createRoom('Metered Video')
    await harness.db.driver.run('UPDATE rooms SET server_room = 1 WHERE room_id = ?', [room.id])
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const file = new File([new Uint8Array(200)], 'clip.mp4', { type: 'video/mp4' })
    await harness.chat.enqueueMessage(room.id, '', {
      localSend: true,
      pendingAttachments: [{ key: 'video-1', name: 'clip.mp4', mimeType: 'video/mp4', size: file.size, file, preset: 'high' }]
    })
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(() => harness.chat.videoVariantStatus('att-1')?.state === 'preparing')
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(uploads.length, 1)
    assert.equal(posts.filter((post) => post.silent === true).length, 0)
    assert.equal(harness.chat.setVideoVariantsAllowMetered(true), true)
    await waitFor(async () => {
      const row = await harness.db.repos.attachments.get('att-1')
      return uploads.length === 3 &&
        harness.chat.videoVariantStatus('att-1')?.state === 'done' &&
        Boolean(row?.variants)
    }, 5000)
    assert.equal(posts.filter((post) => post.silent === true).length, 2)
  } finally {
    if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
    else delete globalThis.localStorage
    if (originalConnection) Object.defineProperty(globalThis.navigator, 'connection', originalConnection)
    else delete globalThis.navigator.connection
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.storage.close('u-video')
  }
})


test('retained universal video primary keeps original bytes and prepares WebM variants at and below selection', async () => {
  const variantCalls = []
  const harness = await createHarness({
    processAttachment: async (file) => ({
      category: 'video',
      blob: file,
      mimeType: 'video/mp4',
      thumbnail: null,
      width: 1920,
      height: 1080,
      duration: 10,
      quality: 'original',
      videoCodec: 'avc',
      audioCodec: 'aac',
      retainedOriginal: true,
      fallbackAvailable: true
    }),
    transcodeVideo: async (_file, preset, options) => {
      variantCalls.push({ preset, options })
      return {
        blob: new Blob([new Uint8Array(preset === 'balanced' ? 140 : 90)], { type: 'video/webm' }),
        mimeType: 'video/webm',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        width: preset === 'balanced' ? 1280 : 852,
        height: preset === 'balanced' ? 720 : 480
      }
    }
  })
  const originalFetch = globalThis.fetch
  const originalConnection = Object.getOwnPropertyDescriptor(globalThis.navigator, 'connection')
  const uploads = []
  const posts = []
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/notification-preview-keys')) return fakeResponse({ body: { keys: [] } })
    if (path.endsWith('/attachments') && options.method === 'POST') {
      uploads.push(path)
      return fakeResponse({ status: 201, body: { id: `att-${uploads.length}` } })
    }
    if (path.endsWith('/messages') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      const decoded = decodeMessage(Buffer.from(body.ciphertext, 'base64url').toString('utf8'))
      posts.push({ silent: body.silent === true, decoded })
      return fakeResponse({
        status: 201,
        body: { message_id: `server-msg-${posts.length}`, epoch: 1, seq: posts.length }
      })
    }
    return fakeResponse()
  }
  Object.defineProperty(globalThis.navigator, 'connection', {
    configurable: true,
    value: { type: 'wifi', effectiveType: '4g', downlink: 20, saveData: false }
  })
  const controller = new AbortController()
  try {
    const room = await harness.chat.createRoom('Retained Video')
    await harness.db.driver.run('UPDATE rooms SET server_room = 1 WHERE room_id = ?', [room.id])
    setSessionToken('token')
    harness.chat.startOutbound(controller.signal)
    const file = new File([new Uint8Array(200)], 'clip.mp4', { type: 'video/mp4' })
    await harness.chat.enqueueMessage(room.id, '', {
      localSend: true,
      pendingAttachments: [{
        key: 'video-1',
        name: 'clip.mp4',
        mimeType: 'video/mp4',
        size: file.size,
        file,
        preset: 'balanced'
      }]
    })
    await waitFor(() => harness.outbox.pending() === 0)
    await waitFor(async () => {
      const row = await harness.db.repos.attachments.get('att-1')
      return uploads.length === 3 &&
        harness.chat.videoVariantStatus('att-1')?.state === 'done' &&
        Boolean(row?.variants)
    })
    assert.deepEqual(variantCalls.map((call) => call.preset), ['balanced', 'small'])
    assert.ok(variantCalls.every((call) => call.options.allowRetainedOriginal === false))
    assert.equal(posts[0].decoded.attachments[0].videoPreset, undefined)
    assert.equal(posts[0].decoded.attachments[0].videoCodec, 'avc')
    assert.equal(posts[0].decoded.attachments[0].audioCodec, 'aac')
    const row = await harness.db.repos.attachments.get('att-1')
    assert.equal(row.video_preset, null)
    assert.equal(row.video_codec, 'avc')
    assert.equal(row.audio_codec, 'aac')
    const variants = JSON.parse(row.variants)
    assert.deepEqual(variants.map((entry) => entry.preset), ['balanced', 'small'])
    assert.ok(variants.every((entry) => entry.mimeType === 'video/webm'))
    assert.ok(variants.every((entry) => entry.name === 'clip.webm'))
    assert.ok(variants.every((entry) => entry.videoCodec === 'vp9' && entry.audioCodec === 'opus'))
    assert.deepEqual(
      posts.filter((post) => post.silent).map((post) => post.decoded.attachmentVariants.variants.map((entry) => entry.preset)),
      [['balanced'], ['balanced', 'small']]
    )
  } finally {
    if (originalConnection) Object.defineProperty(globalThis.navigator, 'connection', originalConnection)
    else delete globalThis.navigator.connection
    setSessionToken(null)
    globalThis.fetch = originalFetch
    controller.abort()
    await harness.storage.close('u-video')
  }
})
