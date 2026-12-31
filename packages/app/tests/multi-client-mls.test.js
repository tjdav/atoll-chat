import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMlsEngine, serializeMlsValue } from '../src/lib/crypto/mls-engine.js'
import {
  ensureKeyPackages,
  createEncryptedRoomGroup,
  restoreRoomGroup,
  persistRoomGroup,
  addMemberByUserId,
  processPendingAdds,
  pollAndJoinWelcomes,
  processPendingRemoves
} from '../src/lib/crypto/mls-sync.js'
import { createMemoryKv } from './helpers/memory-kv.js'

test('MLS group state serializes cleanly across reload and continues encrypting/decrypting', async () => {
  const aliceDb = createMemoryKv()
  const bobDb = createMemoryKv()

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
  const aliceDb = createMemoryKv()
  const bobDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const bobMls = createMlsEngine()

  // Minimal in-memory relay mirroring Rust server endpoints
  const keyPackages = []
  const welcomes = []
  const pendingAdds = []
  const memberBodies = []
  const commits = []

  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })

    if (url === '/api/v1/keypackages/count' && method === 'GET') {
      return json({ unconsumed_count: 0 })
    }
    if (url === '/api/v1/keypackages' && method === 'POST') {
      for (const pkg of body.packages) {
        keyPackages.push({ id: `kp-${keyPackages.length + 1}`, user_id: 'bob', ...pkg })
      }
      return json({ uploaded: body.packages.length, unconsumed_count: keyPackages.length }, 201)
    }
    if (url === '/api/v1/keypackages/claim' && method === 'POST') {
      const kp = keyPackages.shift()
      return json(kp)
    }
    if (url.endsWith('/members') && method === 'POST') {
      if (!body.welcome_data) {
        const kp = keyPackages.shift()
        pendingAdds.push({
          id: `pa-${pendingAdds.length + 1}`,
          target_user_id: body.user_id,
          target_client_id: kp.client_id,
          key_package_id: kp.id,
          cipher_suite: 1,
          key_package_data: kp.key_package_data
        })
        return json({ user_id: body.user_id }, 201)
      }
      memberBodies.push(body)
      const existing = welcomes.find((w) =>
        w.recipient_client_id === body.client_id && !w.consumed)
      if (existing) welcomes.splice(welcomes.indexOf(existing), 1)
      welcomes.push({
        id: `w-${welcomes.length + 1}`,
        room_id: 'room-42',
        recipient_client_id: body.client_id,
        welcome_data: body.welcome_data,
        consumed: false
      })
      return json({ ok: true }, 201)
    }
    if (url === '/api/v1/rooms/room-42/pending-adds' && method === 'GET') {
      return json({ pending_adds: pendingAdds })
    }
    const paConsume = url.match(/^\/api\/v1\/rooms\/room-42\/pending-adds\/([^/]+)\/consume$/)
    if (paConsume && method === 'POST') {
      const index = pendingAdds.findIndex((row) => row.id === paConsume[1])
      if (index >= 0) pendingAdds.splice(index, 1)
      return json({ id: paConsume[1], consumed_at: '2026-01-01T00:00:01Z' })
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
  assert.equal(memberBodies[0].client_id, 'bob-device-12345678')
  assert.equal(memberBodies[0].user_id, 'bob')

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

test('mls-sync applies a queued remove so the removed member leaves the group', async () => {
  const aliceDb = createMemoryKv()
  const bobDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const bobMls = createMlsEngine()

  const keyPackages = []
  const welcomes = []
  const pendingAdds = []
  const commits = []
  const removes = [{ id: 'rm-1', room_id: 'room-42', target_user_id: 'bob' }]
  const consumed = []

  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })

    if (url === '/api/v1/keypackages/count') return json({ unconsumed_count: 0 })
    if (url === '/api/v1/keypackages' && method === 'POST') {
      for (const pkg of body.packages) keyPackages.push({ id: `kp-${keyPackages.length + 1}`, user_id: 'bob', ...pkg })
      return json({ uploaded: body.packages.length }, 201)
    }
    if (url === '/api/v1/keypackages/claim') return json(keyPackages.shift())
    if (url.endsWith('/members') && method === 'POST') {
      if (!body.welcome_data) {
        const kp = keyPackages.shift()
        pendingAdds.push({
          id: `pa-${pendingAdds.length + 1}`,
          target_user_id: body.user_id,
          target_client_id: kp.client_id,
          key_package_id: kp.id,
          cipher_suite: 1,
          key_package_data: kp.key_package_data
        })
        return json({ user_id: body.user_id }, 201)
      }
      welcomes.push({
        id: `w-${welcomes.length + 1}`,
        room_id: 'room-42',
        recipient_client_id: body.client_id,
        welcome_data: body.welcome_data,
        consumed: false
      })
      return json({ ok: true }, 201)
    }
    if (url === '/api/v1/rooms/room-42/pending-adds') return json({ pending_adds: pendingAdds })
    const paConsume = url.match(/^\/api\/v1\/rooms\/room-42\/pending-adds\/([^/]+)\/consume$/)
    if (paConsume && method === 'POST') {
      const index = pendingAdds.findIndex((row) => row.id === paConsume[1])
      if (index >= 0) pendingAdds.splice(index, 1)
      return json({ id: paConsume[1], consumed_at: '2026-01-01T00:00:01Z' })
    }
    if (url.endsWith('/messages') && method === 'POST') {
      commits.push(body)
      return json({ message_id: `msg-${commits.length}` }, 201)
    }
    if (url === '/api/v1/welcomes') return json({ welcomes: welcomes.filter((w) => !w.consumed) })
    if (/^\/api\/v1\/welcomes\/[^/]+$/.test(url) && method === 'GET') {
      return json(welcomes.find((w) => url.endsWith(w.id)))
    }
    if (/^\/api\/v1\/welcomes\/[^/]+\/consume$/.test(url) && method === 'POST') {
      const found = welcomes.find((w) => url.includes(w.id))
      if (found) found.consumed = true
      return json({ consumed: true })
    }
    if (url === '/api/v1/rooms/room-42/pending-removes') {
      return json({ removes: removes.filter((r) => !consumed.includes(r.id)) })
    }
    const consume = url.match(/^\/api\/v1\/rooms\/room-42\/pending-removes\/([^/]+)\/consume$/)
    if (consume && method === 'POST') {
      consumed.push(consume[1])
      return { ok: true, status: 204, json: async () => ({}) }
    }
    return json({}, 404)
  }

  await ensureKeyPackages({ mls: bobMls, db: bobDb, userId: 'bob', clientId: 'bob-device-12345678', token: 'bob-tok', minCount: 1, fetchFn })
  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId: 'room-42', userId: 'alice' })
  await addMemberByUserId({ mls: aliceMls, db: aliceDb, roomId: 'room-42', targetUserId: 'bob', clientId: 'alice-device-123456', token: 'alice-tok', fetchFn })
  await pollAndJoinWelcomes({ mls: bobMls, db: bobDb, token: 'bob-tok', fetchFn })

  // Alice commits the queued remove and only then consumes it.
  const result = await processPendingRemoves({
    mls: aliceMls,
    db: aliceDb,
    roomId: 'room-42',
    selfUserId: 'alice',
    clientId: 'alice-device-123456',
    token: 'alice-tok',
    fetchFn
  })
  assert.deepEqual(result, { processed: 1, targets: ['bob'] })
  assert.deepEqual(consumed, ['rm-1'])
  assert.equal(commits.length, 2)
  assert.equal(commits[1].content_type, 'commit')

  // Bob applies the commit and can no longer read the next application message.
  const applied = await bobMls.decryptMessage('room-42', commits[1].ciphertext)
  assert.notEqual(applied.kind, 'applicationMessage')
  const sealed = await aliceMls.encryptMessage('room-42', 'after the remove')
  await assert.rejects(() => bobMls.decryptMessage('room-42', sealed.ciphertext))

  await aliceDb.destroy()
  await bobDb.destroy()
})


test('processPendingAdds adds a queued user client with metadata and consumes after commit', async () => {
  const aliceDb = createMemoryKv()
  const bobDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const bobMls = createMlsEngine()
  const roomId = 'room-pending'
  const bobClientId = 'bob-pending-client'

  const bobKp = await bobMls.generateKeyPackage(`bob:${bobClientId}`)
  await bobDb.put('meta', 'mls_keypackages', serializeMlsValue([{
    keyPackage: bobKp.keyPackage,
    privateKeyPackage: bobKp.privateKeyPackage,
    encodedKeyPackage: bobKp.encodedKeyPackage
  }]))
  const pendingRow = {
    id: 'pa-1',
    target_user_id: 'bob',
    target_bot_id: null,
    target_client_id: bobClientId,
    key_package_id: 'kp-bob',
    cipher_suite: 1,
    key_package_data: bobKp.encodedKeyPackage,
    queued_at: '2026-01-01T00:00:00Z'
  }
  const botRow = {
    id: 'pa-bot',
    target_user_id: null,
    target_bot_id: 'bot-1',
    target_client_id: 'bot-client',
    key_package_id: 'kp-bot',
    cipher_suite: 1,
    key_package_data: bobKp.encodedKeyPackage,
    queued_at: '2026-01-01T00:00:00Z'
  }
  const order = []
  const memberBodies = []
  const consumed = []
  let welcome = null

  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })

    if (url === `/api/v1/rooms/${roomId}/pending-adds` && method === 'GET') {
      const rows = [botRow]
      if (!consumed.includes(pendingRow.id)) rows.unshift(pendingRow)
      return json({ pending_adds: rows })
    }
    if (url.endsWith('/members') && method === 'POST') {
      order.push('member')
      memberBodies.push(body)
      welcome = {
        id: 'w-pending',
        room_id: roomId,
        recipient_client_id: body.client_id,
        welcome_data: body.welcome_data,
        consumed: false
      }
      return json({ ok: true }, 201)
    }
    if (url.endsWith('/messages') && method === 'POST') {
      order.push('commit')
      return json({ message_id: 'm-commit' }, 201)
    }
    if (url === `/api/v1/rooms/${roomId}/pending-adds/${pendingRow.id}/consume` && method === 'POST') {
      order.push('consume')
      consumed.push(pendingRow.id)
      return json({ id: pendingRow.id, consumed_at: '2026-01-01T00:00:01Z' })
    }
    if (url === '/api/v1/welcomes' && method === 'GET') {
      return json({ welcomes: welcome && !welcome.consumed ? [welcome] : [] })
    }
    if (url === `/api/v1/welcomes/${welcome?.id}` && method === 'GET') {
      return json(welcome)
    }
    if (url === `/api/v1/welcomes/${welcome?.id}/consume` && method === 'POST') {
      if (welcome) welcome.consumed = true
      return json({ consumed: true })
    }
    return json({}, 404)
  }

  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId, userId: 'alice' })
  const result = await processPendingAdds({
    mls: aliceMls,
    db: aliceDb,
    roomId,
    selfUserId: 'alice',
    clientId: 'alice-client',
    token: 'alice-tok',
    fetchFn
  })

  assert.deepEqual(result, { processed: 1, added: 1, targets: [bobClientId] })
  assert.deepEqual(order, ['commit', 'member', 'consume'])
  assert.equal(memberBodies.length, 1)
  assert.equal(memberBodies[0].user_id, 'bob')
  assert.equal(memberBodies[0].client_id, bobClientId)
  assert.equal(memberBodies[0].pending_add_id, 'pa-1')
  assert.deepEqual(consumed, ['pa-1'], 'bot-target pending add is untouched')

  const joined = await pollAndJoinWelcomes({ mls: bobMls, db: bobDb, token: 'bob-tok', fetchFn })
  assert.equal(joined.length, 1)
  assert.equal(joined[0].roomId, roomId)
  const sealed = await aliceMls.encryptMessage(roomId, 'pending add secret')
  const opened = await bobMls.decryptMessage(roomId, sealed.ciphertext)
  assert.equal(opened.plaintext, 'pending add secret')

  await aliceDb.destroy()
  await bobDb.destroy()
})

test('processPendingAdds skips and consumes a client already present in the local MLS group', async () => {
  const aliceDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const roomId = 'room-skip-present'
  const bobClientId = 'bob-present-client'
  const bobMls = createMlsEngine()
  const bobKp = await bobMls.generateKeyPackage(`bob:${bobClientId}`)

  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId, userId: 'alice' })
  await aliceMls.addMember(roomId, bobKp.encodedKeyPackage)
  await persistRoomGroup({ mls: aliceMls, db: aliceDb, roomId })

  const consumed = []
  let posts = 0
  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })
    if (url === `/api/v1/rooms/${roomId}/pending-adds` && method === 'GET') {
      return json({
        pending_adds: [{
          id: 'pa-present',
          target_user_id: 'bob',
          target_bot_id: null,
          target_client_id: bobClientId,
          key_package_id: 'kp-bob',
          cipher_suite: 1,
          key_package_data: bobKp.encodedKeyPackage
        }]
      })
    }
    if (url === `/api/v1/rooms/${roomId}/pending-adds/pa-present/consume` && method === 'POST') {
      consumed.push('pa-present')
      return json({ id: 'pa-present', consumed_at: '2026-01-01T00:00:01Z' })
    }
    if (method === 'POST' && (url.endsWith('/members') || url.endsWith('/messages'))) {
      posts += 1
      return json({}, 500)
    }
    return json({}, 404)
  }

  const result = await processPendingAdds({
    mls: aliceMls,
    db: aliceDb,
    roomId,
    selfUserId: 'alice',
    clientId: 'alice-client',
    token: 'alice-tok',
    fetchFn
  })

  assert.deepEqual(result, { processed: 1, added: 0, targets: [bobClientId] })
  assert.equal(posts, 0, 'no new welcome or commit for an already-present client')
  assert.deepEqual(consumed, ['pa-present'])

  await aliceDb.destroy()
})

test('processPendingAdds rolls back and retries after an epoch mismatch', async () => {
  const aliceDb = createMemoryKv()
  const bobDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const bobMls = createMlsEngine()
  const roomId = 'room-epoch-race'
  const bobClientId = 'bob-race-client'
  const bobKp = await bobMls.generateKeyPackage(`bob:${bobClientId}`)
  await bobDb.put('meta', 'mls_keypackages', serializeMlsValue([{
    keyPackage: bobKp.keyPackage,
    privateKeyPackage: bobKp.privateKeyPackage,
    encodedKeyPackage: bobKp.encodedKeyPackage
  }]))

  const consumed = []
  let welcome = null
  let commitAttempts = 0
  let memberPosts = 0
  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })

    if (url === `/api/v1/rooms/${roomId}/pending-adds` && method === 'GET') {
      return json({
        pending_adds: consumed.includes('pa-race') ? [] : [{
          id: 'pa-race',
          target_user_id: 'bob',
          target_bot_id: null,
          target_client_id: bobClientId,
          key_package_id: 'kp-race',
          cipher_suite: 1,
          key_package_data: bobKp.encodedKeyPackage
        }]
      })
    }
    if (url.endsWith('/members') && method === 'POST') {
      memberPosts += 1
      welcome = {
        id: `w-race-${commitAttempts}`,
        room_id: roomId,
        recipient_client_id: body.client_id,
        welcome_data: body.welcome_data,
        consumed: false
      }
      return json({ ok: true }, 201)
    }
    if (url.endsWith('/messages') && method === 'POST') {
      commitAttempts += 1
      if (commitAttempts === 1) return json({ error: 'epoch_mismatch' }, 409)
      return json({ message_id: 'm-ok' }, 201)
    }
    if (url === `/api/v1/rooms/${roomId}/pending-adds/pa-race/consume` && method === 'POST') {
      consumed.push('pa-race')
      return json({ id: 'pa-race', consumed_at: '2026-01-01T00:00:01Z' })
    }
    if (url === '/api/v1/welcomes' && method === 'GET') {
      return json({ welcomes: welcome && !welcome.consumed ? [welcome] : [] })
    }
    if (url === `/api/v1/welcomes/${welcome?.id}` && method === 'GET') {
      return json(welcome)
    }
    if (url === `/api/v1/welcomes/${welcome?.id}/consume` && method === 'POST') {
      if (welcome) welcome.consumed = true
      return json({ consumed: true })
    }
    return json({}, 404)
  }

  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId, userId: 'alice' })
  const result = await processPendingAdds({
    mls: aliceMls,
    db: aliceDb,
    roomId,
    selfUserId: 'alice',
    clientId: 'alice-client',
    token: 'alice-tok',
    fetchFn
  })

  assert.deepEqual(result, { processed: 1, added: 1, targets: [bobClientId] })
  assert.equal(commitAttempts, 2)
  assert.equal(memberPosts, 1, 'the rejected commit attempt did not post a Welcome')
  assert.deepEqual(consumed, ['pa-race'])
  assert.equal(await aliceMls.getEpoch(roomId), 1, 'rolled back before retrying the commit')

  const joined = await pollAndJoinWelcomes({ mls: bobMls, db: bobDb, token: 'bob-tok', fetchFn })
  assert.equal(joined.length, 1)
  const sealed = await aliceMls.encryptMessage(roomId, 'retry after race')
  const opened = await bobMls.decryptMessage(roomId, sealed.ciphertext)
  assert.equal(opened.plaintext, 'retry after race')

  await aliceDb.destroy()
  await bobDb.destroy()
})


test('processPendingAdds replaces an already-present client when repair is requested', async () => {
  const aliceDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const bobMls = createMlsEngine()
  const roomId = 'room-exact-repair'
  const bobClientId = 'bob-stuck-client'

  const initialKp = await bobMls.generateKeyPackage(`bob:${bobClientId}`)
  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId, userId: 'alice' })
  await aliceMls.addMember(roomId, initialKp.encodedKeyPackage)
  await persistRoomGroup({ mls: aliceMls, db: aliceDb, roomId })
  assert.equal(await aliceMls.hasClient(roomId, 'bob', bobClientId), true)

  const repairKp = await bobMls.generateKeyPackage(`bob:${bobClientId}`)
  const commits = []
  const memberBodies = []
  const consumed = []
  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })
    if (url === `/api/v1/rooms/${roomId}/pending-adds` && method === 'GET') {
      return json({
        pending_adds: consumed.includes('pa-repair') ? [] : [{
          id: 'pa-repair',
          target_user_id: 'bob',
          target_bot_id: null,
          target_client_id: bobClientId,
          key_package_id: 'kp-repair',
          cipher_suite: 1,
          key_package_data: repairKp.encodedKeyPackage,
          repair: true
        }]
      })
    }
    if (url === `/api/v1/rooms/${roomId}/pending-adds/pa-repair/consume` && method === 'POST') {
      consumed.push('pa-repair')
      return json({ id: 'pa-repair' })
    }
    if (url.endsWith('/messages') && method === 'POST') {
      commits.push(body)
      return json({ message_id: `m-${commits.length}` }, 201)
    }
    if (url.endsWith('/members') && method === 'POST') {
      memberBodies.push(body)
      return json({ ok: true }, 201)
    }
    return json({}, 404)
  }

  const result = await processPendingAdds({
    mls: aliceMls,
    db: aliceDb,
    roomId,
    selfUserId: 'alice',
    clientId: 'alice-client',
    token: 'alice-tok',
    fetchFn
  })

  assert.deepEqual(result, { processed: 1, added: 1, targets: [bobClientId] })
  assert.equal(commits.length, 2, 'one remove commit and one re-add commit')
  assert.equal(memberBodies.length, 1, 'fresh Welcome posted for the re-added client')
  assert.equal(memberBodies[0].client_id, bobClientId)
  assert.equal(await aliceMls.hasClient(roomId, 'bob', bobClientId), true)
  assert.deepEqual(consumed, ['pa-repair'])
  await aliceDb.destroy()
})

test('processPendingRemoves removes only the targeted client leaf', async () => {
  const aliceDb = createMemoryKv()
  const bobADb = createMemoryKv()
  const bobBDb = createMemoryKv()
  const aliceMls = createMlsEngine()
  const bobAMls = createMlsEngine()
  const bobBMls = createMlsEngine()
  const roomId = 'room-client-remove'
  const clientA = 'bob-client-a-1234'
  const clientB = 'bob-client-b-1234'

  const kpA = await bobAMls.generateKeyPackage(`bob:${clientA}`)
  const kpB = await bobBMls.generateKeyPackage(`bob:${clientB}`)
  await createEncryptedRoomGroup({ mls: aliceMls, db: aliceDb, roomId, userId: 'alice' })
  const addedA = await aliceMls.addMember(roomId, kpA.encodedKeyPackage)
  const welcomeA = bobAMls.decodeWelcomeEnvelope(addedA.encodedWelcome)
  await bobAMls.joinFromWelcome(roomId, {
    welcome: welcomeA.welcome,
    keyPackage: kpA.keyPackage,
    privateKeyPackage: kpA.privateKeyPackage,
    ratchetTree: welcomeA.ratchetTree
  })
  const addedB = await aliceMls.addMember(roomId, kpB.encodedKeyPackage)
  const welcomeB = bobBMls.decodeWelcomeEnvelope(addedB.encodedWelcome)
  await bobBMls.joinFromWelcome(roomId, {
    welcome: welcomeB.welcome,
    keyPackage: kpB.keyPackage,
    privateKeyPackage: kpB.privateKeyPackage,
    ratchetTree: welcomeB.ratchetTree
  })
  // Bob A must process the second add commit to reach the current epoch.
  await bobAMls.decryptMessage(roomId, addedB.encodedCommit)
  await persistRoomGroup({ mls: aliceMls, db: aliceDb, roomId })

  const commits = []
  const consumed = []
  const removes = [{
    id: 'rm-client-a',
    room_id: roomId,
    target_user_id: 'bob',
    target_client_id: clientA
  }]
  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })
    if (url === `/api/v1/rooms/${roomId}/pending-removes` && method === 'GET') {
      return json({ removes: removes.filter((row) => !consumed.includes(row.id)) })
    }
    if (url.startsWith(`/api/v1/rooms/${roomId}/pending-removes/`) && url.endsWith('/consume') && method === 'POST') {
      consumed.push(url.split('/').at(-2))
      return json({})
    }
    if (url.endsWith('/messages') && method === 'POST') {
      commits.push(JSON.parse(opts.body))
      return json({ message_id: `msg-${commits.length}` }, 201)
    }
    return json({}, 404)
  }

  const result = await processPendingRemoves({
    mls: aliceMls,
    db: aliceDb,
    roomId,
    selfUserId: 'bob',
    clientId: 'bob-client-b-1234',
    token: 'alice-tok',
    fetchFn
  })

  assert.deepEqual(result, { processed: 1, targets: ['bob'] })
  assert.deepEqual(consumed, ['rm-client-a'])
  assert.equal(commits.length, 1)
  assert.equal(commits[0].content_type, 'commit')

  // Bob A is removed; Bob B remains in the group and can read new messages.
  await bobAMls.decryptMessage(roomId, commits[0].ciphertext)
  await bobBMls.decryptMessage(roomId, commits[0].ciphertext)
  const sealed = await aliceMls.encryptMessage(roomId, 'only bob b reads this')
  await assert.rejects(() => bobAMls.decryptMessage(roomId, sealed.ciphertext))
  const opened = await bobBMls.decryptMessage(roomId, sealed.ciphertext)
  assert.equal(opened.plaintext, 'only bob b reads this')

  await aliceDb.destroy()
  await bobADb.destroy()
  await bobBDb.destroy()
})
