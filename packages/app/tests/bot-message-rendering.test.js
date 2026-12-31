import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ed25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { bytesToBase64Url } from '../src/lib/c2sp.js'
import { bytesToB64u } from '../src/lib/bot/crypto.js'
import { derivePublisherKeyPair, sealRoomCiphertext } from '../src/lib/bot/publisher-keys.js'
import {
  botMessageSigningBytes,
  botMessageSpecSigningBytes,
  verifyBotMessageSignature
} from '../src/lib/bot/message-signature-verify.js'
import { createNodeDriver } from './helpers/sqlite.js'

const enc = new TextEncoder()

const signBotMessage = (secretKey, roomId, ciphertextBytes) =>
  bytesToB64u(ed25519.sign(botMessageSigningBytes({ roomId, ciphertext: ciphertextBytes }), secretKey))

const waitFor = async (condition, { timeout = 2000, interval = 15 } = {}) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await condition()) return true
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  return false
}

const createBotHarness = async ({ bot = null, routed = [] } = {}) => {
  const exportKey = crypto.getRandomValues(new Uint8Array(64))
  const exportKeyB64 = bytesToBase64Url(exportKey)
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-bot', { driver: createNodeDriver() })
  const socketHandlers = new Map()
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: () => {},
    subscribeUser: () => {},
    connect: () => {}
  }
  const preferenceValues = new Map()
  const preferences = {
    get: (key) => preferenceValues.get(key),
    set: (key, value) => preferenceValues.set(key, value),
    delete: (key) => preferenceValues.delete(key),
    keys: () => [...preferenceValues.keys()]
  }
  const secureStorage = {
    get: async (key) => key === 'derived:identity_private_key' ? exportKeyB64 : null
  }
  const auth = {
    session: () => ({ user_id: 'u-bot' }),
    roomSecretsKey: (bytes) => hkdf(sha256, bytes, new Uint8Array(32), enc.encode('room-secrets-v1'), 32)
  }
  const harness = {
    db,
    socketHandlers,
    secureStorage,
    auth,
    storage,
    preferences
  }
  harness.chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth,
    secureStorage,
    preferences,
    storage,
    socket,
    settings: { get: () => undefined },
    crypto: {
      mls: () => ({
        hasGroup: () => false,
        decryptMessage: async () => { throw new Error('no mls') }
      }),
      mlsSync: {
        ensureKeyPackages: async () => {},
        pollWelcomes: async () => []
      }
    },
    notificationRouter: { route: (notification, context) => { routed.push({ notification, context }) } },
    ...(bot ? { bot } : {}),
    i18n: { t: (key) => key }
  }))
  harness.close = () => storage.close('u-bot')
  return harness
}

const seedBot = async (db, botId, { displayName = 'Helper Bot', identityPublicKey, active = true } = {}) => {
  await db.repos.bots.upsert({
    id: botId,
    capsule_id: 'cap_1',
    display_name: displayName,
    handle: 'helper',
    status: 'active',
    key_bundle_version: 1,
    metadata_json: JSON.stringify({
      keyBundle: {
        version: 1,
        botIdentityPubkey: identityPublicKey,
        active
      }
    }),
    updated_at: Date.now()
  })
}

test('bot message signatures verify runtime and length-prefixed encodings', () => {
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const publicKey = bytesToB64u(ed25519.getPublicKey(secret))
  const ciphertext = crypto.getRandomValues(new Uint8Array(48))
  const runtimeSig = bytesToB64u(ed25519.sign(botMessageSigningBytes({ roomId: 'r1', ciphertext }), secret))
  const specSig = bytesToB64u(ed25519.sign(botMessageSpecSigningBytes({
    roomId: 'r1', epoch: 4, contentType: 'application', ciphertext
  }), secret))

  assert.equal(verifyBotMessageSignature({
    signature: runtimeSig, publicKey, roomId: 'r1', ciphertext
  }), true)
  assert.equal(verifyBotMessageSignature({
    signature: specSig, publicKey, roomId: 'r1', ciphertext, epoch: 4, contentType: 'application'
  }), true)
  assert.equal(verifyBotMessageSignature({
    signature: runtimeSig, publicKey, roomId: 'r2', ciphertext
  }), false)

  const tampered = new Uint8Array(ciphertext)
  tampered[0] ^= 1
  assert.equal(verifyBotMessageSignature({
    signature: runtimeSig, publicKey, roomId: 'r1', ciphertext: tampered
  }), false)
})

test('bot room messages decrypt through the publisher key, verify signature and cache bot metadata', async () => {
  const harness = await createBotHarness()
  try {
    const room = await harness.chat.createRoom('Bot room')
    const botSecret = crypto.getRandomValues(new Uint8Array(32))
    const botId = 'bot_1'
    await seedBot(harness.db, botId, {
      displayName: 'Helper Bot',
      identityPublicKey: bytesToB64u(ed25519.getPublicKey(botSecret))
    })
    const epoch = 2
    const pair = await harness.chat.roomPublisherKey(room.id, epoch)
    const payload = {
      text: 'Hello from the bot',
      attachments: [{
        id: 'att_1',
        serverAttachmentId: 'att_1',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: 12,
        paddedSize: 12,
        inputKey: 'a2V5',
        encrypted: true
      }]
    }
    const wire = await sealRoomCiphertext(payload, pair.publicKey)
    const bytes = new Uint8Array(Buffer.from(wire, 'base64url'))
    const signature = signBotMessage(botSecret, room.id, bytes)
    await harness.db.repos.messages.upsert({
      message_id: 'm-bot-1',
      room_id: room.id,
      sender_id: botId,
      sender_type: 'bot',
      bot_key_leaf_index: 1,
      bot_signature: signature,
      epoch,
      seq: 1,
      content_type: 'application',
      ciphertext: bytes,
      plaintext: null,
      send_state: 'sent',
      created_at: Date.now()
    })

    const list = await harness.chat.listMessages(room.id)
    const message = list.find((item) => item.id === 'm-bot-1')
    assert.ok(message)
    assert.equal(message.plaintext, 'Hello from the bot')
    assert.equal(message.state, 'ready')
    assert.equal(message.senderType, 'bot')
    assert.equal(message.bot.id, botId)
    assert.equal(message.bot.displayName, 'Helper Bot')
    assert.equal(message.bot.deleted, false)
    assert.equal(message.bot.keyLeafIndex, 1)
    assert.equal(message.bot.signatureValid, true)
    assert.equal(message.attachments.length, 1)
    assert.equal(message.attachments[0].name, 'notes.txt')
    const stored = await harness.db.repos.messages.get('m-bot-1')
    assert.equal(stored.plaintext, 'Hello from the bot')
    assert.equal(stored.bot_signature_valid, 1)
  } finally {
    await harness.close()
  }
})

test('bot room messages with an invalid signature stay unreadable and marked invalid', async () => {
  const harness = await createBotHarness()
  try {
    const room = await harness.chat.createRoom('Bot room invalid')
    const botSecret = crypto.getRandomValues(new Uint8Array(32))
    const otherSecret = crypto.getRandomValues(new Uint8Array(32))
    const botId = 'bot_2'
    await seedBot(harness.db, botId, {
      displayName: 'Helper Bot',
      identityPublicKey: bytesToB64u(ed25519.getPublicKey(otherSecret))
    })
    const pair = await harness.chat.roomPublisherKey(room.id, 0)
    const wire = await sealRoomCiphertext({ text: 'forged' }, pair.publicKey)
    const bytes = new Uint8Array(Buffer.from(wire, 'base64url'))
    const signature = signBotMessage(botSecret, room.id, bytes)
    await harness.db.repos.messages.upsert({
      message_id: 'm-bot-bad',
      room_id: room.id,
      sender_id: botId,
      sender_type: 'bot',
      bot_key_leaf_index: 1,
      bot_signature: signature,
      epoch: 0,
      seq: 1,
      content_type: 'application',
      ciphertext: bytes,
      plaintext: null,
      send_state: 'sent',
      created_at: Date.now()
    })

    const list = await harness.chat.listMessages(room.id)
    const message = list.find((item) => item.id === 'm-bot-bad')
    assert.ok(message)
    assert.equal(message.state, 'invalid')
    assert.equal(message.plaintext, '')
    assert.equal(message.bot.signatureValid, false)
    const stored = await harness.db.repos.messages.get('m-bot-bad')
    assert.equal(stored.plaintext, null)
    assert.equal(stored.bot_signature_valid, 0)
    assert.equal(stored.decrypt_state, 'invalid')
  } finally {
    await harness.close()
  }
})

test('realtime bot message events decrypt, verify, and route edits/deletes', async () => {
  const harness = await createBotHarness()
  try {
    const room = await harness.chat.createRoom('Realtime bot room')
    const botSecret = crypto.getRandomValues(new Uint8Array(32))
    const botId = 'bot_rt'
    await seedBot(harness.db, botId, {
      displayName: 'Realtime Bot',
      identityPublicKey: bytesToB64u(ed25519.getPublicKey(botSecret))
    })
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const seen = []
    harness.chat.onMessage((message) => seen.push(message))
    const pair = await harness.chat.roomPublisherKey(room.id, 1)
    const wire = await sealRoomCiphertext({ text: 'Realtime hello' }, pair.publicKey)
    const bytes = new Uint8Array(Buffer.from(wire, 'base64url'))
    const signature = signBotMessage(botSecret, room.id, bytes)
    await harness.socketHandlers.get('message.new')({
      id: 'm-bot-rt',
      room_id: room.id,
      sender_type: 'bot',
      sender_id: botId,
      bot_id: botId,
      epoch: 1,
      seq: 7,
      content_type: 'application',
      ciphertext: wire,
      bot_signature: signature,
      bot_key_leaf_index: 1,
      created_at: new Date().toISOString()
    })

    const message = seen.find((item) => item.id === 'm-bot-rt')
    assert.ok(message)
    assert.equal(message.plaintext, 'Realtime hello')
    assert.equal(message.senderType, 'bot')
    assert.equal(message.bot.displayName, 'Realtime Bot')
    assert.equal(message.bot.signatureValid, true)

    const editedWire = await sealRoomCiphertext({ text: 'Realtime edited' }, pair.publicKey)
    const editedBytes = new Uint8Array(Buffer.from(editedWire, 'base64url'))
    const editedSignature = signBotMessage(botSecret, room.id, editedBytes)
    await harness.socketHandlers.get('message.edited')({
      id: 'm-bot-rt',
      edit_of: 'm-bot-rt',
      edit_sequence: 2,
      room_id: room.id,
      sender_type: 'bot',
      sender_id: botId,
      ciphertext: editedWire,
      bot_signature: editedSignature,
      bot_key_leaf_index: 1,
      created_at: new Date().toISOString()
    })
    assert.equal((await harness.chat.listMessages(room.id))[0].plaintext, 'Realtime edited')

    await harness.socketHandlers.get('message.deleted')({
      id: 'm-bot-rt', message_id: 'm-bot-rt', room_id: room.id
    })
    const deleted = (await harness.chat.listMessages(room.id))[0]
    assert.equal(deleted.deleted, true)

    // Invalid realtime signature never becomes visible plaintext.
    const forgedWire = await sealRoomCiphertext({ text: 'should not display' }, pair.publicKey)
    await harness.socketHandlers.get('message.new')({
      id: 'm-bot-forged',
      room_id: room.id,
      sender_type: 'bot',
      sender_id: botId,
      bot_id: botId,
      epoch: 1,
      seq: 8,
      content_type: 'application',
      ciphertext: forgedWire,
      bot_signature: bytesToB64u(new Uint8Array(64).fill(1)),
      bot_key_leaf_index: 1,
      created_at: new Date().toISOString()
    })
    const rows = await harness.chat.listMessages(room.id)
    const forged = rows.find((item) => item.id === 'm-bot-forged')
    assert.ok(forged)
    assert.equal(forged.state, 'invalid')
    assert.equal(forged.plaintext, '')
    stop()
  } finally {
    await harness.close()
  }
})
test('blocked bots are filtered from message lists and muted/blocked bots suppress notifications', async () => {
  const prefs = new Map([
    ['bot_blocked', { blocked: true, muted: false }],
    ['bot_muted', { blocked: false, muted: true }],
    ['bot_ok', { blocked: false, muted: false }]
  ])
  const botContext = {
    botPreferences: async (botId) => prefs.get(botId) ?? { blocked: false, muted: false }
  }
  const harness = await createBotHarness({ bot: botContext })
  try {
    const room = await harness.chat.createRoom('Bot prefs room')
    const botSecret = crypto.getRandomValues(new Uint8Array(32))
    const identityPublicKey = bytesToB64u(ed25519.getPublicKey(botSecret))
    for (const botId of ['bot_blocked', 'bot_muted', 'bot_ok']) {
      await seedBot(harness.db, botId, { displayName: botId, identityPublicKey })
    }
    const pair = await harness.chat.roomPublisherKey(room.id, 0)
    const makeMessage = async (id, botId, text, seq) => {
      const wire = await sealRoomCiphertext({ text }, pair.publicKey)
      const bytes = new Uint8Array(Buffer.from(wire, 'base64url'))
      const signature = signBotMessage(botSecret, room.id, bytes)
      await harness.db.repos.messages.upsert({
        message_id: id,
        room_id: room.id,
        sender_id: botId,
        sender_type: 'bot',
        bot_key_leaf_index: 1,
        bot_signature: signature,
        epoch: 0,
        seq,
        content_type: 'application',
        ciphertext: bytes,
        plaintext: null,
        send_state: 'sent',
        created_at: Date.now()
      })
    }
    await makeMessage('m-blocked', 'bot_blocked', 'hidden', 1)
    await makeMessage('m-muted', 'bot_muted', 'muted message', 2)
    await makeMessage('m-ok', 'bot_ok', 'visible', 3)

    const list = await harness.chat.listMessages(room.id)
    assert.equal(list.some((message) => message.id === 'm-blocked'), false)
    assert.equal(list.some((message) => message.id === 'm-muted'), true)
    assert.equal(list.some((message) => message.id === 'm-ok'), true)
    const window = await harness.chat.listMessageWindow(room.id, { limit: 10 })
    assert.equal(window.messages.some((message) => message.id === 'm-blocked'), false)
    assert.equal(window.messages.length, 2)
  } finally {
    await harness.close()
  }

  const routed = []
  const notifyHarness = await createBotHarness({ bot: botContext, routed })
  try {
    const room = await notifyHarness.chat.createRoom('Notify room')
    const botSecret = crypto.getRandomValues(new Uint8Array(32))
    const identityPublicKey = bytesToB64u(ed25519.getPublicKey(botSecret))
    for (const botId of ['bot_blocked', 'bot_muted', 'bot_ok']) {
      await seedBot(notifyHarness.db, botId, { displayName: botId, identityPublicKey })
    }
    const stop = notifyHarness.chat.startRealtime(new AbortController().signal)
    const pair = await notifyHarness.chat.roomPublisherKey(room.id, 0)
    const onMessageNew = notifyHarness.socketHandlers.get('message.new')
    let seq = 0
    for (const botId of ['bot_blocked', 'bot_muted', 'bot_ok']) {
      seq += 1
      const wire = await sealRoomCiphertext({ text: `message from ${botId}` }, pair.publicKey)
      const bytes = new Uint8Array(Buffer.from(wire, 'base64url'))
      await onMessageNew({
        id: `m-notify-${botId}`,
        room_id: room.id,
        sender_type: 'bot',
        sender_id: botId,
        bot_id: botId,
        epoch: 0,
        seq,
        content_type: 'application',
        ciphertext: wire,
        bot_signature: signBotMessage(botSecret, room.id, bytes),
        bot_key_leaf_index: 1,
        created_at: new Date().toISOString()
      })
    }
    assert.equal(routed.length, 1)
    assert.equal(routed[0].notification.senderUserId, 'bot_ok')
    stop()
  } finally {
    await notifyHarness.close()
  }
})
