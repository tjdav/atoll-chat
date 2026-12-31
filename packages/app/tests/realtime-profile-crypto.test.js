import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deriveProfileKey, sealProfileField, openProfileField } from '../src/lib/crypto/profile-crypto.js'
import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import { createNodeDriver } from './helpers/sqlite.js'

test('profile-crypto seals and opens display names with AES-256-GCM (>=28 bytes base64url) and rejects tampering', async () => {
  const exportKey = crypto.getRandomValues(new Uint8Array(32))
  const key = await deriveProfileKey(exportKey)

  const sealed = await sealProfileField('Alice Rivera', key)
  assert.match(sealed, /^[A-Za-z0-9_-]+$/)
  const decodedLen = Buffer.from(sealed.replace(/-/g, '+').replace(/_/g, '/'), 'base64').length
  assert.ok(decodedLen >= 28 && decodedLen <= 284)

  // Cross-device decryption using the same OPAQUE exportKey
  const key2 = await deriveProfileKey(exportKey)
  assert.equal(await openProfileField(sealed, key2), 'Alice Rivera')

  // Tampering fails GCM auth tag
  const tampered = sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA')
  await assert.rejects(() => openProfileField(tampered, key2))
})

test('chat.startRealtime dispatches Sockudo message.new, message.edited, reaction.added, and message.deleted into storage', async () => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  await storage.openSqlite('u-rt', { driver: createNodeDriver() })
  const cryptoApi = (await cryptoPlugin.client.context(testContext({})))(testContext({}))
  const plaintextCrypto = {
    mls: () => ({
      hasGroup: () => true,
      decryptMessage: async (_roomId, wire) => {
        let base64 = String(wire).replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4 !== 0) base64 += '='
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
        return { plaintext: new TextDecoder().decode(bytes) }
      },
      encryptMessage: async (_roomId, text) => ({ ciphertext: text, epoch: 1 })
    }),
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => [],
      restoreRoomGroup: async () => false,
      createRoomGroup: async () => false
    }
  }
  const handlers = new Map()
  const subscribed = []
  const fakeSocket = {
    on(event, cb) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(cb)
      return () => {}
    },
    subscribeUser: (uid) => subscribed.push(`private-user-${uid}`),
    connect: async () => {}
  }

  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-rt' }) },
    storage,
    crypto: plaintextCrypto,
    socket: fakeSocket
  }))

  const received = []
  const ac = new AbortController()
  chat.onMessage((m) => received.push(m), ac.signal)
  chat.startRealtime(ac.signal)

  assert.deepEqual(subscribed, ['private-user-u-rt'])

  // 1. Incoming message.new
  for (const h of handlers.get('message.new') ?? []) {
    await h({ room_id: 'r-rt', message_id: 'm-1', ciphertext: btoa('Hello realtime!'), sender_id: 'Bob' })
  }
  let list = await chat.listMessages('r-rt')
  assert.equal(list.length, 1)
  assert.equal(list[0].plaintext, 'Hello realtime!')

  // 2. Incoming message.edited
  for (const h of handlers.get('message.edited') ?? []) {
    await h({ room_id: 'r-rt', message_id: 'm-1', ciphertext: btoa('Hello edited realtime!') })
  }
  list = await chat.listMessages('r-rt')
  assert.equal(list[0].plaintext, 'Hello edited realtime!')
  assert.equal(list[0].edited, true)

  // 3. Incoming reaction.added (server payload uses the `reaction` field)
  for (const h of handlers.get('reaction.added') ?? []) {
    await h({ id: 'rx-1', room_id: 'r-rt', message_id: 'm-1', reaction: '🎉', sender_user_id: 'u-bob' })
  }
  list = await chat.listMessages('r-rt')
  assert.deepEqual(list[0].reactions, [{ emoji: '🎉', count: 1, byMe: false, by: ['u-bob'] }])

  // A second reactor (the local user) preserves the first reactor and marks byMe.
  for (const h of handlers.get('reaction.added') ?? []) {
    await h({ id: 'rx-2', room_id: 'r-rt', message_id: 'm-1', reaction: '🎉', sender_user_id: 'u-rt' })
  }
  list = await chat.listMessages('r-rt')
  assert.deepEqual(list[0].reactions, [{ emoji: '🎉', count: 2, byMe: true, by: ['u-bob', 'u-rt'] }])
  assert.deepEqual(received.at(-1).reactions, [{ emoji: '🎉', count: 2, byMe: true, by: ['u-bob', 'u-rt'] }])

  // 4. Incoming reaction.removed removes the rows again
  for (const h of handlers.get('reaction.removed') ?? []) {
    await h({ id: 'rx-1', room_id: 'r-rt', message_id: 'm-1' })
    await h({ id: 'rx-2', room_id: 'r-rt', message_id: 'm-1' })
  }
  list = await chat.listMessages('r-rt')
  assert.deepEqual(list[0].reactions, [])

  // 5. Incoming message.deleted
  for (const h of handlers.get('message.deleted') ?? []) {
    await h({ room_id: 'r-rt', message_id: 'm-1' })
  }
  list = await chat.listMessages('r-rt')
  assert.equal(list.length, 1)
  assert.equal(list[0].deleted, true)
  assert.equal(list[0].plaintext, '')
  assert.ok(received.length >= 5)

  ac.abort()
})
