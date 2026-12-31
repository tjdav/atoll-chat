import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'
import {
  decryptCapsuleAsset,
  decryptCapsuleAssetBytes,
  encryptCapsuleAssetBytes,
  unwrapAssetContentKey,
  wrapAssetContentKey
} from '../src/lib/bot/assets.js'
import { generateUserKeyPair } from '../src/lib/bot/crypto.js'
import { derivePublisherKeyPair } from '../src/lib/bot/publisher-keys.js'

test('capsule asset blobs encrypt and unwrap through room-epoch and user key wraps', async () => {
  const plaintext = new TextEncoder().encode('fake png bytes')
  const encrypted = await encryptCapsuleAssetBytes(plaintext)
  assert.equal(encrypted.contentKey.length, 43)
  assert.deepEqual(await decryptCapsuleAssetBytes(encrypted.ciphertext, encrypted.contentKey), plaintext)
  await assert.rejects(() => decryptCapsuleAssetBytes('bad', encrypted.contentKey), (err) => err.code === 'invalid_asset_ciphertext')

  const rmk = new Uint8Array(32).fill(21)
  const pair = derivePublisherKeyPair(rmk, 2)
  const user = generateUserKeyPair()
  const roomWrap = await wrapAssetContentKey(encrypted.contentKey, pair.publicKey)
  const userWrap = await wrapAssetContentKey(encrypted.contentKey, user.publicKey)
  assert.equal((await unwrapAssetContentKey(roomWrap, pair.secretKey)).length, 32)
  assert.equal((await unwrapAssetContentKey(userWrap, user.secretKey)).length, 32)

  const asset = {
    id: 'asset_1',
    mime_type: 'image/png',
    ciphertext: encrypted.ciphertext,
    key_wraps: [
      { recipient_kind: 'room-epoch', recipient_id: 'room_1', epoch: 2, wrapped_key: roomWrap },
      { recipient_kind: 'user', recipient_id: 'u1', wrapped_key: userWrap }
    ]
  }
  const viaRoom = await decryptCapsuleAsset({
    asset,
    roomId: 'room_1',
    roomSecretForEpoch: async (epoch) => (epoch === 2 ? pair.secretKey : null)
  })
  assert.deepEqual(viaRoom.bytes, plaintext)
  assert.equal(viaRoom.mimeType, 'image/png')

  const viaUser = await decryptCapsuleAsset({
    asset,
    userId: 'u1',
    userSecret: user.secretKey
  })
  assert.deepEqual(viaUser.bytes, plaintext)

  await assert.rejects(() => decryptCapsuleAsset({
    asset,
    roomId: 'room_2',
    roomSecretForEpoch: async () => pair.secretKey
  }), (err) => err.code === 'asset_key_wrap_unavailable')
})

test('bot plugin decrypts capsule assets with the room publisher key', async () => {
  const plaintext = new TextEncoder().encode('asset payload')
  const encrypted = await encryptCapsuleAssetBytes(plaintext)
  const rmk = new Uint8Array(32).fill(9)
  const pair = derivePublisherKeyPair(rmk, 4)
  const user = generateUserKeyPair()
  const wrap = await wrapAssetContentKey(encrypted.contentKey, pair.publicKey)
  const asset = {
    id: 'asset_2',
    mime_type: 'text/plain',
    ciphertext: encrypted.ciphertext,
    key_wraps: [{ recipient_kind: 'room-epoch', recipient_id: 'room_1', epoch: 4, wrapped_key: wrap }]
  }
  const factory = await botPlugin.client.context(testContext({}))
  const plugin = factory(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
    chat: { roomPublisherKey: async (roomId, epoch) => roomId === 'room_1' && epoch === 4 ? pair : null }
  }))
  const opened = await plugin.decryptCapsuleAsset({ asset, roomId: 'room_1' })
  assert.deepEqual(opened.bytes, plaintext)
  assert.equal(opened.mimeType, 'text/plain')

  // Explicit user-secret decryption also works for user-scoped assets.
  const userWrap = await wrapAssetContentKey(encrypted.contentKey, user.publicKey)
  const userAsset = {
    ...asset,
    key_wraps: [{ recipient_kind: 'user', recipient_id: 'u1', wrapped_key: userWrap }]
  }
  const viaUser = await plugin.decryptCapsuleAsset({
    asset: userAsset,
    roomId: 'room_1',
    userSecret: user.secretKey
  })
  assert.deepEqual(viaUser.bytes, plaintext)
})

test('bot plugin uploads slot assets with room publisher key wraps', async () => {
  const fileBytes = new TextEncoder().encode('hello asset')
  const rmk = new Uint8Array(32).fill(33)
  const pair = derivePublisherKeyPair(rmk, 2)
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: 'asset_9',
        scope_kind: 'room',
        scope_key: 'room_1',
        mime_type: 'image/png',
        size_bytes: fileBytes.length
      })
    }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      crypto: { mls: () => ({ getEpoch: async () => 2 }) },
      chat: { roomPublisherKey: async (roomId, epoch) => roomId === 'room_1' && epoch === 2 ? pair : null }
    }))
    const uploaded = await plugin.uploadCapsuleAssetForSlot({
      capsuleId: 'cap_1',
      scopeKind: 'room',
      scopeKey: 'room_1',
      fileBytes,
      mimeType: 'image/png'
    })
    assert.equal(uploaded.id, 'asset_9')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/v1/capsules/cap_1/assets')
    assert.equal(calls[0].method, 'POST')
    const body = calls[0].body
    assert.equal(body.scope_kind, 'room')
    assert.equal(body.scope_key, 'room_1')
    assert.equal(body.mime_type, 'image/png')
    assert.equal(body.size_bytes, fileBytes.length)
    assert.equal(body.key_wraps.length, 1)
    assert.equal(body.key_wraps[0].recipient_kind, 'room-epoch')
    assert.equal(body.key_wraps[0].recipient_id, 'room_1')
    assert.equal(body.key_wraps[0].epoch, 2)
    const decrypted = await decryptCapsuleAsset({
      asset: { ciphertext: body.ciphertext, mime_type: body.mime_type, key_wraps: body.key_wraps },
      roomId: 'room_1',
      roomSecretForEpoch: async (epoch) => epoch === 2 ? pair.secretKey : null
    })
    assert.deepEqual(decrypted.bytes, fileBytes)
    assert.equal(decrypted.mimeType, 'image/png')
    await assert.rejects(
      () => plugin.uploadCapsuleAssetForSlot({ capsuleId: 'cap_1', scopeKind: 'room', scopeKey: '', fileBytes }),
      (err) => err.code === 'asset_scope_key_required'
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('bot plugin uploads session-scoped assets to the session room publisher key', async () => {
  const fileBytes = new TextEncoder().encode('session image')
  const rmk = new Uint8Array(32).fill(51)
  const pair = derivePublisherKeyPair(rmk, 3)
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null
    calls.push({ url: String(url), method: options.method ?? 'GET', body })
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: `asset_${calls.length}`,
        scope_kind: body?.scope_kind,
        scope_key: body?.scope_key,
        mime_type: body?.mime_type,
        size_bytes: body?.size_bytes
      })
    }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const loadedSessions = [{ id: 'sess_1', roomId: 'room_1' }]
    const plugin = factory(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      crypto: { mls: () => ({ getEpoch: async () => 3 }) },
      chat: { roomPublisherKey: async (roomId, epoch) => roomId === 'room_1' && epoch === 3 ? pair : null },
      session: { list: async () => loadedSessions }
    }))
    const uploaded = await plugin.uploadCapsuleAssetForSlot({
      capsuleId: 'cap_1',
      scopeKind: 'session',
      scopeKey: 'sess_1',
      fileBytes,
      mimeType: 'image/png'
    })
    assert.equal(uploaded.id, 'asset_1')
    assert.equal(calls.length, 1)
    const body = calls[0].body
    assert.equal(body.scope_kind, 'session')
    assert.equal(body.scope_key, 'sess_1')
    assert.equal(body.key_wraps.length, 1)
    assert.equal(body.key_wraps[0].recipient_kind, 'room-epoch')
    assert.equal(body.key_wraps[0].recipient_id, 'room_1')
    assert.equal(body.key_wraps[0].epoch, 3)
    const decrypted = await decryptCapsuleAsset({
      asset: { ciphertext: body.ciphertext, mime_type: body.mime_type, key_wraps: body.key_wraps },
      roomId: 'room_1',
      roomSecretForEpoch: async (epoch) => epoch === 3 ? pair.secretKey : null
    })
    assert.deepEqual(decrypted.bytes, fileBytes)

    // Explicit scopeRoomId avoids needing the session lookup.
    loadedSessions.length = 0
    await plugin.uploadCapsuleAssetForSlot({
      capsuleId: 'cap_1',
      scopeKind: 'session',
      scopeKey: 'sess_2',
      scopeRoomId: 'room_1',
      fileBytes,
      mimeType: 'image/png'
    })
    assert.equal(calls.length, 2)
    assert.equal(calls[1].body.scope_key, 'sess_2')
    assert.equal(calls[1].body.key_wraps[0].recipient_id, 'room_1')

    await assert.rejects(
      () => plugin.uploadCapsuleAssetForSlot({
        capsuleId: 'cap_1',
        scopeKind: 'session',
        scopeKey: 'sess_missing',
        fileBytes,
        mimeType: 'image/png'
      }),
      (err) => err.code === 'session_room_unavailable'
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('bot plugin rewraps room-scoped asset keys to the current epoch after decrypt', async () => {
  const plaintext = new TextEncoder().encode('rewrap me')
  const encrypted = await encryptCapsuleAssetBytes(plaintext)
  const rmk = new Uint8Array(32).fill(44)
  const oldPair = derivePublisherKeyPair(rmk, 2)
  const currentPair = derivePublisherKeyPair(rmk, 5)
  const oldWrap = await wrapAssetContentKey(encrypted.contentKey, oldPair.publicKey)
  const asset = {
    id: 'asset_7',
    mime_type: 'image/png',
    ciphertext: encrypted.ciphertext,
    key_wraps: [{ recipient_kind: 'room-epoch', recipient_id: 'room_1', epoch: 2, wrapped_key: oldWrap }]
  }
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      crypto: { mls: () => ({ getEpoch: async () => 5 }) },
      chat: {
        roomPublisherKey: async (roomId, epoch) => {
          if (roomId !== 'room_1') return null
          if (epoch === 2) return oldPair
          if (epoch === 5) return currentPair
          return null
        }
      }
    }))
    const opened = await plugin.decryptCapsuleAsset({ asset, capsuleId: 'cap_1', roomId: 'room_1' })
    assert.deepEqual(opened.bytes, plaintext)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/v1/capsules/cap_1/assets/asset_7/wraps')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].body.recipient_kind, 'room-epoch')
    assert.equal(calls[0].body.recipient_id, 'room_1')
    assert.equal(calls[0].body.epoch, 5)
    const rewrapped = await decryptCapsuleAsset({
      asset: {
        id: 'asset_7',
        mime_type: 'image/png',
        ciphertext: encrypted.ciphertext,
        key_wraps: [{
          recipient_kind: 'room-epoch',
          recipient_id: 'room_1',
          epoch: 5,
          wrapped_key: calls[0].body.wrapped_key
        }]
      },
      roomId: 'room_1',
      roomSecretForEpoch: async (epoch) => epoch === 5 ? currentPair.secretKey : null
    })
    assert.deepEqual(rewrapped.bytes, plaintext)

    // Once the current-epoch wrap is present, no further wrap request is sent.
    asset.key_wraps.push({
      recipient_kind: 'room-epoch',
      recipient_id: 'room_1',
      epoch: 5,
      wrapped_key: calls[0].body.wrapped_key
    })
    await plugin.decryptCapsuleAsset({ asset, capsuleId: 'cap_1', roomId: 'room_1' })
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})
