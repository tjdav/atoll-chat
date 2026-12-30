import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  clearUserEncryptionKey,
  decodeStoredSecret,
  ensureUserEncryptionKey,
  userKeyStorageId
} from '../src/lib/bot/user-keys.js'
import { bytesToB64u, generateUserKeyPair, publicKeyForSecret } from '../src/lib/bot/crypto.js'

function memorySecureStorage () {
  const values = new Map()
  return {
    values,
    async get (key) { return values.get(key) ?? null },
    async set (key, value) { values.set(key, value); return value },
    async delete (key) { values.delete(key); return true }
  }
}

test('user key lifecycle registers missing keys and reuses matching local secrets', async () => {
  const secureStorage = memorySecureStorage()
  let serverKey = null
  let puts = 0
  const api = {
    getUserEncryptionKey: async () => {
      if (!serverKey) throw Object.assign(new Error('not found'), { status: 404 })
      return { encryption_pubkey: serverKey, version: 1 }
    },
    setUserEncryptionKey: async (pub) => {
      puts += 1
      serverKey = pub
      return { encryption_pubkey: pub, version: puts }
    }
  }

  const first = await ensureUserEncryptionKey({ api, secureStorage, userId: 'u1' })
  assert.equal(puts, 1)
  assert.equal(first.registered, true)
  assert.equal(first.rotated, false)
  assert.equal(first.publicKey, publicKeyForSecret(first.secretKey))
  assert.equal(serverKey, first.publicKey)
  assert.equal(secureStorage.values.has(userKeyStorageId('u1')), true)
  assert.deepEqual(decodeStoredSecret(secureStorage.values.get(userKeyStorageId('u1'))), first.secretKey)

  const second = await ensureUserEncryptionKey({ api, secureStorage, userId: 'u1' })
  assert.equal(puts, 1)
  assert.equal(second.registered, false)
  assert.equal(second.rotated, false)
  assert.deepEqual(second.secretKey, first.secretKey)

  // A local secret with no server registration republishes the public key.
  serverKey = null
  const third = await ensureUserEncryptionKey({ api, secureStorage, userId: 'u1' })
  assert.equal(puts, 2)
  assert.equal(third.publicKey, first.publicKey)
})

test('user key lifecycle refuses silent mismatch unless rotation is requested', async () => {
  const secureStorage = memorySecureStorage()
  const existing = generateUserKeyPair()
  await secureStorage.set(userKeyStorageId('u2'), bytesToB64u(existing.secretKey))
  let serverKey = generateUserKeyPair().publicKey
  let puts = 0
  const api = {
    getUserEncryptionKey: async () => ({ encryption_pubkey: serverKey, version: 1 }),
    setUserEncryptionKey: async (pub) => {
      puts += 1
      serverKey = pub
      return { encryption_pubkey: pub }
    }
  }

  await assert.rejects(
    () => ensureUserEncryptionKey({ api, secureStorage, userId: 'u2' }),
    (err) => err.code === 'user_encryption_key_mismatch'
  )
  assert.equal(puts, 0)

  const rotated = await ensureUserEncryptionKey({ api, secureStorage, userId: 'u2', rotate: true })
  assert.equal(puts, 1)
  assert.equal(rotated.rotated, true)
  assert.equal(rotated.publicKey, serverKey)
  assert.notEqual(rotated.publicKey, publicKeyForSecret(existing.secretKey))

  // A missing local secret with an existing server key rotates and stores a new key.
  secureStorage.values.clear()
  const replacement = await ensureUserEncryptionKey({ api, secureStorage, userId: 'u2' })
  assert.equal(puts, 2)
  assert.equal(replacement.rotated, true)
  assert.notEqual(replacement.publicKey, rotated.publicKey)
  assert.deepEqual(decodeStoredSecret(secureStorage.values.get(userKeyStorageId('u2'))), replacement.secretKey)

  assert.equal(await clearUserEncryptionKey({ secureStorage, userId: 'u2' }), true)
  assert.equal(secureStorage.values.has(userKeyStorageId('u2')), false)
})
