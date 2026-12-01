import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMlsEngine } from '../src/lib/crypto/mls-engine.js'
import {
  ensureKeyPackages,
  createEncryptedRoomGroup,
  restoreRoomGroup,
  addMemberByUserId,
  pollAndJoinWelcomes
} from '../src/lib/crypto/mls-sync.js'
import { createUserDatabase } from '../src/lib/storage/idb-store.js'

test('MLS group state serializes cleanly across reload and continues encrypting/decrypting', async () => {
  const aliceDb = createUserDatabase('u-alice-reload', { backend: 'memory' })
  const bobDb = createUserDatabase('u-bob-reload', { backend: 'memory' })

  const alice1 = createMlsEngine()
  const bob1 = createMlsEngine()

  const bobKp = await bob1.generateKeyPackage('bob')
  await createEncryptedRoomGroup({ mls: alice1, db: aliceDb, roomId: 'room-reload', userId: 'alice' })
  const added = await alice1.addMember('room-reload', bobKp.encodedKeyPackage)
  const { welcome, ratchetTree } = bob1.decodeWelcomeEnvelope(added.encodedWelcome)
  await bob1.joinFromWelcome('room-reload', {
    welcome,
    keyPackage: bobKp.keyPackage,
    privateKeyPackage: bobKp.privateKeyPackage,
    ratchetTree
  })

  // Persist both states to encrypted IndexedDB
  await aliceDb.put('meta', 'mls_group:room-reload', alice1.exportGroupState('room-reload'))
  await bobDb.put('meta', 'mls_group:room-reload', bob1.exportGroupState('room-reload'))

  // Simulate full reload with fresh engines
  const alice2 = createMlsEngine()
  const bob2 = createMlsEngine()
  assert.equal(await restoreRoomGroup({ mls: alice2, db: aliceDb, roomId: 'room-reload' }), true)
  assert.equal(await restoreRoomGroup({ mls: bob2, db: bobDb, roomId: 'room-reload' }), true)

  const sealed = await alice2.encryptMessage('room-reload', 'Survived reload!')
  const opened = await bob2.decryptMessage('room-reload', sealed.ciphertext)
  assert.equal(opened.plaintext, 'Survived reload!')

  await aliceDb.destroy()
  await bobDb.destroy()
})

test('2-client mls-sync orchestrates KeyPackage upload/claim, Welcome/Commit, and encrypted messaging', async () => {
  const aliceDb = createUserDatabase('u-alice-sync', { backend: 'memory' })
  const bobDb = createUserDatabase('u-bob-sync', { backend: 'memory' })
  const aliceMls = createMlsEngine()
  const bobMls = createMlsEngine()

  // Minimal in-memory relay mirroring Rust server endpoints
  const keyPackages = []
  const welcomes = []
  const commits = []

  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}

    if (url === '/api/v1/keypackages/count' && method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ unconsumed_count: 0 }) }
    }
    if (url === '/api/v1/keypackages' && method === 'POST') {
      for (const pkg of body.packages) {
        keyPackages.push({ id: `kp-${keyPackages.length + 1}`, user_id: 'bob', ...pkg })
      }
      return { ok: true, status: 201, json: async () => ({ uploaded: body.packages.length, unconsumed_count: keyPackages.length }) }
    }
    if (url === '/api/v1/keypackages/claim' && method === 'POST') {
      const kp = keyPackages.shift()
      return { ok: true, status: 200, json: async () => kp }
    }
    if (url.endsWith('/members') && method === 'POST') {
      welcomes.push({ id: `w-${welcomes.length + 1}`, room_id: 'room-42', welcome_data: body.welcome_data, consumed: false })
      return { ok: true, status: 201, json: async () => ({ ok: true }) }
    }
    if (url.endsWith('/messages') && method === 'POST') {
      commits.push(body)
      return { ok: true, status: 201, json: async () => ({ message_id: `msg-${commits.length}` }) }
    }
    if (url === '/api/v1/welcomes' && method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ welcomes: welcomes.filter((w) => !w.consumed) }) }
    }
    const wDetail = url.match(/^\/api\/v1\/welcomes\/([^/]+)$/)
    if (wDetail && method === 'GET') {
      const found = welcomes.find((w) => w.id === wDetail[1])
      return { ok: true, status: 200, json: async () => found }
    }
    const wConsume = url.match(/^\/api\/v1\/welcomes\/([^/]+)\/consume$/)
    if (wConsume && method === 'POST') {
      const found = welcomes.find((w) => w.id === wConsume[1])
      if (found) found.consumed = true
      return { ok: true, status: 200, json: async () => ({ id: wConsume[1], consumed: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  // 1. Bob uploads KeyPackages
  const uploaded = await ensureKeyPackages({
    mls: bobMls,
    db: bobDb,
    userId: 'bob',
    clientId: 'bob-device-12345678',
    token: 'bob-tok',
    minCount: 2,
    fetchFn
  })
  assert.equal(uploaded.uploaded, 2)

  // 2. Alice creates room group and adds Bob
  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId: 'room-42', userId: 'alice' })
  const added = await addMemberByUserId({
    mls: aliceMls,
    db: aliceDb,
    roomId: 'room-42',
    targetUserId: 'bob',
    clientId: 'alice-device-123456',
    token: 'alice-tok',
    fetchFn
  })
  assert.equal(added.epoch, 1)
  assert.equal(commits.length, 1)
  assert.equal(commits[0].content_type, 'commit')

  // 3. Bob polls Welcomes, joins MLS group, and consumes Welcome
  const joined = await pollAndJoinWelcomes({ mls: bobMls, db: bobDb, token: 'bob-tok', fetchFn })
  assert.equal(joined.length, 1)
  assert.equal(joined[0].roomId, 'room-42')
  assert.equal(welcomes[0].consumed, true)

  // 4. Alice encrypts and Bob decrypts
  const sealed = await aliceMls.encryptMessage('room-42', 'Secret from Alice to Bob')
  const opened = await bobMls.decryptMessage('room-42', sealed.ciphertext)
  assert.equal(opened.plaintext, 'Secret from Alice to Bob')

  await aliceDb.destroy()
  await bobDb.destroy()
})
