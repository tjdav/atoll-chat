import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { bytesToBase64Url } from '../src/lib/c2sp.js'
import { derivePublisherKeyPair } from '../src/lib/bot/publisher-keys.js'
import { createNodeDriver } from './helpers/sqlite.js'

const enc = new TextEncoder()

const createLifecycleHarness = async () => {
  const exportKey = crypto.getRandomValues(new Uint8Array(64))
  const exportKeyB64 = bytesToBase64Url(exportKey)
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-pubkey', { driver: createNodeDriver() })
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
  const preferences = {
    get: () => null,
    set: () => {},
    delete: () => {}
  }
  let route = { rail: 'core.chat', id: 'default' }
  const router = {
    getRoute: () => route,
    subscribe: () => () => {}
  }
  const instanceContext = {
    auth: {
      session: () => ({ user_id: 'u-pubkey' }),
      roomSecretsKey: (bytes) => hkdf(sha256, bytes, new Uint8Array(32), enc.encode('room-secrets-v1'), 32)
    },
    secureStorage: { get: async (key) => key === 'derived:identity_private_key' ? exportKeyB64 : null },
    preferences,
    storage,
    socket,
    router,
    settings: { get: () => undefined },
    crypto: {
      mls: () => ({ hasGroup: () => false, decryptMessage: async () => { throw new Error('no mls') } }),
      mlsSync: { ensureKeyPackages: async () => {}, pollWelcomes: async () => [] }
    },
    notificationRouter: { route: () => {} },
    i18n: { t: (key) => key }
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  return {
    db,
    storage,
    socketHandlers,
    instanceContext,
    chat,
    setRoute: (next) => { route = next },
    close: () => storage.close('u-pubkey')
  }
}

test('publisher key events persist only locally verified publications', async () => {
  const harness = await createLifecycleHarness()
  try {
    const room = await harness.chat.createRoom('Publisher room')
    const pair = await harness.chat.roomPublisherKey(room.id, 2)
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const onKeyUpdated = harness.socketHandlers.get('room.publisher_key_updated')
    assert.equal(typeof onKeyUpdated, 'function')

    await onKeyUpdated({
      room_id: room.id,
      epoch: 2,
      publisher_public_key: pair.publicKey,
      signer_user_id: 'u2',
      signature: 'sig-1',
      kt_leaf_index: 7
    })
    const stored = await harness.db.repos.roomPublisherKeys.get(room.id, 2, 'u2')
    assert.equal(stored.public_key, pair.publicKey)
    assert.equal(stored.signature, 'sig-1')
    assert.equal(stored.kt_leaf_index, 7)

    const wrong = derivePublisherKeyPair(new Uint8Array(32).fill(99), 3)
    await onKeyUpdated({
      room_id: room.id,
      epoch: 3,
      publisher_public_key: wrong.publicKey,
      signer_user_id: 'u2',
      signature: 'sig-2'
    })
    assert.equal(await harness.db.repos.roomPublisherKeys.get(room.id, 3, 'u2'), null)
    stop()
  } finally {
    await harness.close()
  }
})

test('realtime route open and epoch updates ensure the current room publisher key is published', async () => {
  const harness = await createLifecycleHarness()
  try {
    const room = await harness.chat.createRoom('Epoch room')
    const calls = []
    harness.instanceContext.bot = {
      ensureRoomPublisherKey: async (roomId, epoch) => {
        calls.push({ roomId, epoch })
        return { publicKey: 'pub' }
      }
    }
    harness.setRoute({ rail: 'core.chat', id: room.id })
    const stop = harness.chat.startRealtime(new AbortController().signal)
    assert.deepEqual(calls[0], { roomId: room.id, epoch: undefined })

    await harness.socketHandlers.get('epoch.updated')({ room_id: room.id, epoch: 4 })
    assert.ok(calls.some((call) => call.roomId === room.id && call.epoch === 4))

    await harness.chat.roomPublisherKey(room.id, 5)
    assert.ok(calls.some((call) => call.roomId === room.id && call.epoch === 5))
    stop()
  } finally {
    await harness.close()
  }
})
