import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  PUBLISHER_KEY_INFO,
  ROOM_MESSAGE_INFO,
  decryptSurfaceSnapshot,
  derivePublisherKeyPair,
  openRoomCiphertext,
  publisherKeySigningBytes,
  sealRoomCiphertext,
  signPublisherKey,
  verifyPublisherKeySignature
} from '../src/lib/bot/publisher-keys.js'
import {
  BOT_INFO,
  bytesToB64u,
  generateUserKeyPair,
  sealJson
} from '../src/lib/bot/crypto.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { ed25519 } from '@noble/curves/ed25519.js'

test('publisher key derivation is deterministic per room RMK and epoch', () => {
  const rmk = new Uint8Array(32).fill(9)
  const a = derivePublisherKeyPair(rmk, 0)
  const a2 = derivePublisherKeyPair(rmk, 0)
  const b = derivePublisherKeyPair(rmk, 1)
  assert.equal(PUBLISHER_KEY_INFO, 'room-publisher-key-v1')
  assert.deepEqual(a.secretKey, a2.secretKey)
  assert.equal(a.publicKey, a2.publicKey)
  assert.notEqual(a.publicKey, b.publicKey)
  assert.equal(a.epoch, 0)
  assert.throws(() => derivePublisherKeyPair(null), /room RMK required/)
})

test('publisher key signing bytes and signatures verify against identity key', () => {
  const identitySecret = hkdf(sha256, new Uint8Array(32).fill(3), new Uint8Array(32), new TextEncoder().encode('identity-ed25519-v1'), 32)
  const identityPublic = ed25519.getPublicKey(identitySecret)
  const descriptor = { roomId: 'room_1', epoch: 2, publicKey: 'abc' }
  const signature = signPublisherKey(identitySecret, descriptor)
  assert.equal(verifyPublisherKeySignature(signature, identityPublic, descriptor), true)
  assert.equal(verifyPublisherKeySignature(signature, identityPublic, { ...descriptor, epoch: 3 }), false)
  assert.equal(verifyPublisherKeySignature('bad', identityPublic, descriptor), false)
  assert.equal(publisherKeySigningBytes(descriptor).byteLength > 0, true)
})

test('room ciphertext seals/opens with the derived key using runtime info', async () => {
  const key = derivePublisherKeyPair(new Uint8Array(32).fill(4), 2)
  const payload = { text: 'Hello from bot', count: 2 }
  const ciphertext = await sealRoomCiphertext(payload, key.publicKey)
  const opened = await openRoomCiphertext(ciphertext, key.secretKey)
  assert.equal(ROOM_MESSAGE_INFO, 'bot-room-message-v1')
  assert.deepEqual(opened, payload)
  const other = derivePublisherKeyPair(new Uint8Array(32).fill(5), 2)
  await assert.rejects(() => openRoomCiphertext(ciphertext, other.secretKey))
  await assert.rejects(() => openRoomCiphertext('not-base64-json', key.secretKey), /invalid_room_ciphertext/)
})

test('surface snapshots decrypt shared publisher state and user overlay and merge', async () => {
  const rmk = new Uint8Array(32).fill(7)
  const publisher = derivePublisherKeyPair(rmk, 0)
  const user = generateUserKeyPair()
  const sharedPlain = { result: 'Ask', privateHint: 'shared' }
  const overlayPlain = { result: 'It is certain.' }
  const sharedCiphertext = await sealRoomCiphertext(sharedPlain, publisher.publicKey)
  const overlayEnvelope = await sealJson(overlayPlain, user.publicKey, BOT_INFO.userMessage)
  const overlayCiphertext = bytesToB64u(new TextEncoder().encode(JSON.stringify(overlayEnvelope)))
  const decrypted = await decryptSurfaceSnapshot({
    snapshot: {
      sequence: 4,
      shared_ciphertext: sharedCiphertext,
      overlay_ciphertext: overlayCiphertext,
      expires_at: '2030-01-01T00:00:00Z'
    },
    sharedSecret: publisher.secretKey,
    userSecret: user.secretKey
  })
  assert.deepEqual(decrypted.shared, sharedPlain)
  assert.deepEqual(decrypted.overlay, overlayPlain)
  assert.deepEqual(decrypted.state, { result: 'It is certain.', privateHint: 'shared' })
  assert.equal(decrypted.sequence, 4)
  assert.equal(decrypted.expiresAt, '2030-01-01T00:00:00Z')
  await assert.rejects(
    () => decryptSurfaceSnapshot({ snapshot: { shared_ciphertext: sharedCiphertext } }),
    (err) => err.code === 'publisher_secret_required'
  )
  await assert.rejects(
    () => decryptSurfaceSnapshot({ snapshot: { overlay_ciphertext: overlayCiphertext } }),
    (err) => err.code === 'user_secret_required'
  )
})

test('bot plugin publishes signed room publisher keys and decrypts surface state', async () => {
  const { default: botPlugin } = await import('../src/plugins/bot-plugin.js')
  const rmk = new Uint8Array(32).fill(11)
  const pair = derivePublisherKeyPair(rmk, 3)
  const identitySecret = new Uint8Array(32).fill(5)
  const identityPublic = ed25519.getPublicKey(identitySecret)
  const user = generateUserKeyPair()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    return { ok: true, status: 200, json: async () => ({ room_id: 'room_1', epoch: 3, public_key: pair.publicKey }) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      chat: { roomPublisherKey: async (roomId, epoch) => roomId === 'room_1' && epoch === 3 ? pair : null },
      crypto: { mls: () => ({ getEpoch: async () => 3 }) },
      secureStorage: {
        get: async (key) => key === 'derived:identity_private_key' ? bytesToB64u(identitySecret) : null
      },
      auth: {
        session: () => ({ user_id: 'u1' }),
        deriveIdentityKey: async () => identitySecret
      }
    }))
    const published = await plugin.publishRoomPublisherKey('room_1')
    assert.equal(published.publicKey, pair.publicKey)
    assert.equal(published.epoch, 3)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/v1/rooms/room_1/publisher-keys')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].body.epoch, 3)
    assert.equal(calls[0].body.public_key, pair.publicKey)
    assert.equal(verifyPublisherKeySignature(calls[0].body.signature, identityPublic, {
      roomId: 'room_1', epoch: 3, publicKey: pair.publicKey
    }), true)
    await plugin.getPublisherKeys('room_1', 3)
    assert.equal(calls[1].method, 'GET')
    assert.equal(calls[1].url, '/api/v1/rooms/room_1/publisher-keys?epoch=3')

    const sharedPlain = { result: 'Yes' }
    const overlayPlain = { result: 'Definitely' }
    const sharedCiphertext = await sealRoomCiphertext(sharedPlain, pair.publicKey)
    const overlayEnvelope = await sealJson(overlayPlain, user.publicKey, BOT_INFO.userMessage)
    const overlayCiphertext = bytesToB64u(new TextEncoder().encode(JSON.stringify(overlayEnvelope)))
    const decrypted = await plugin.decryptSurfaceState({
      roomId: 'room_1',
      snapshot: { sequence: 2, shared_ciphertext: sharedCiphertext, overlay_ciphertext: overlayCiphertext },
      userSecret: user.secretKey
    })
    assert.equal(decrypted.epoch, 3)
    assert.deepEqual(decrypted.state, { result: 'Definitely' })
    assert.deepEqual(decrypted.shared, sharedPlain)
    assert.deepEqual(decrypted.overlay, overlayPlain)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('bot plugin deduplicates ensured publisher key publication per room epoch', async () => {
  const { default: botPlugin } = await import('../src/plugins/bot-plugin.js')
  const rmk = new Uint8Array(32).fill(13)
  const pair = derivePublisherKeyPair(rmk, 4)
  const calls = []
  const chatCalls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    return { ok: true, status: 200, json: async () => ({ room_id: 'room_1', epoch: 4, public_key: pair.publicKey }) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      chat: {
        roomPublisherKey: async (roomId, epoch, options = {}) => {
          chatCalls.push({ roomId, epoch, noPublish: options.noPublish })
          return roomId === 'room_1' && epoch === 4 ? pair : null
        }
      },
      crypto: { mls: () => ({ getEpoch: async () => 4 }) },
      auth: { session: () => ({ user_id: 'u1' }) }
    }))
    const first = await plugin.ensureRoomPublisherKey('room_1', 4)
    const second = await plugin.ensureRoomPublisherKey('room_1', 4)
    assert.equal(first, second)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].body.epoch, 4)
    assert.deepEqual(chatCalls, [{ roomId: 'room_1', epoch: 4, noPublish: true }])
  } finally {
    globalThis.fetch = originalFetch
  }
})
