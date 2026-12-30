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
  const factory = await botPlugin.client.context({})
  const plugin = factory({
    auth: { session: () => ({ user_id: 'u1' }) },
    capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
    chat: { roomPublisherKey: async (roomId, epoch) => roomId === 'room_1' && epoch === 4 ? pair : null }
  })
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
