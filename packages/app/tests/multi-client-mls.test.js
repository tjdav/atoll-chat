import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ensureKeyPackages,
  createEncryptedRoomGroup,
  restoreRoomGroup,
  addMemberByUserId,
  processPendingAdds,
  pollAndJoinWelcomes,
  processPendingRemoves
} from '../src/lib/crypto/mls-sync.js'
import {
  createFetchTransport,
  createTestCoreCryptoEngine,
  toBase64
} from './helpers/corecrypto-node.js'

const createMeta = () => {
  const values = new Map()
  return { get: (key) => values.get(key) ?? null, put: (key, value) => values.set(key, value) }
}

const welcomeFor = (engine, bundle) => {
  if (!bundle?.welcome) return null
  if (bundle.welcome instanceof Uint8Array) return new engine.module.Welcome(bundle.welcome)
  if (bundle.welcome instanceof engine.module.Welcome) return bundle.welcome
  return new engine.module.Welcome(bundle.welcome.serialize())
}

const joinWelcome = async (engine, roomId, bundle) => {
  const welcome = welcomeFor(engine, bundle)
  if (!welcome) throw new Error('missing welcome in bundle')
  return engine.joinFromWelcome(roomId, welcome)
}

test('CoreCrypto group state re-attaches after clearing the in-memory group set', async () => {
  const alice = await createTestCoreCryptoEngine({ userId: 'alice', clientId: 'alice-device-123456' })
  const bob = await createTestCoreCryptoEngine({ userId: 'bob', clientId: 'bob-device-12345678' })
  await createEncryptedRoomGroup({ mls: alice, roomId: 'room-reload', userId: 'alice' })
  const bobKp = await bob.generateKeyPackage()
  const bundle = await alice.addMember('room-reload', bobKp)
  await joinWelcome(bob, 'room-reload', bundle)

  assert.equal(alice.hasGroup('room-reload'), true)
  alice.deleteGroup('room-reload')
  assert.equal(alice.hasGroup('room-reload'), false)
  assert.equal(await restoreRoomGroup({ mls: alice, roomId: 'room-reload' }), true)
  assert.equal(alice.hasGroup('room-reload'), true)

  const sealed = await alice.encryptMessage('room-reload', 'Survived reload!')
  const opened = await bob.decryptMessage('room-reload', sealed.ciphertext)
  assert.equal(opened.plaintext, 'Survived reload!')
})

async function createRelayHarness ({ roomId, aliceClientId = 'alice-device-123456', bobClientId = 'bob-device-12345678' } = {}) {
  const keyPackages = []
  const welcomes = []
  const pendingAdds = []
  const memberBodies = []
  const commits = []
  const removes = []
  const consumedRemoves = []
  const botWelcomes = []

  const fetchFn = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : {}
    const json = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })

    if (url === '/api/v1/keypackages/count' && method === 'GET') {
      return json({ total: keyPackages.length, by_client: { [bobClientId]: keyPackages.length } })
    }
    if (url === '/api/v1/keypackages' && method === 'POST') {
      for (const pkg of body.packages) keyPackages.push({ id: `kp-${keyPackages.length + 1}`, ...pkg })
      return json({ uploaded: body.packages.length }, 201)
    }
    if (url.endsWith('/members') && method === 'POST') {
      if (!body.welcome_data) {
        const kp = keyPackages.shift()
        pendingAdds.push({
          id: `pa-${pendingAdds.length + 1}`,
          target_user_id: body.user_id,
          target_bot_id: null,
          target_client_id: kp.client_id,
          key_package_id: kp.id,
          cipher_suite: 1,
          key_package_data: kp.key_package_data
        })
        return json({ user_id: body.user_id }, 201)
      }
      memberBodies.push(body)
      welcomes.push({
        id: `w-${welcomes.length + 1}`,
        room_id: roomId,
        recipient_user_id: body.user_id,
        recipient_client_id: body.client_id,
        welcome_data: body.welcome_data,
        consumed: false
      })
      return json({ ok: true }, 201)
    }
    const botWelcome = url.match(/^\/api\/v1\/rooms\/([^/]+)\/bots\/([^/]+)\/welcome$/)
    if (botWelcome && method === 'POST') {
      botWelcomes.push({ roomId: botWelcome[1], botId: botWelcome[2], body })
      const pending = pendingAdds.find((row) => row.id === body.pending_add_id)
      if (pending) pending.consumed_at = '2026-01-01T00:00:01Z'
      return json({ welcome_id: `bw-${botWelcomes.length}`, mls_state: 'welcome-ready' }, 201)
    }
    if (url === `/api/v1/rooms/${roomId}/pending-adds` && method === 'GET') {
      return json({ pending_adds: pendingAdds.filter((row) => !row.consumed_at) })
    }
    const paConsume = url.match(new RegExp(`^/api/v1/rooms/${roomId}/pending-adds/([^/]+)/consume$`))
    if (paConsume && method === 'POST') {
      const found = pendingAdds.find((row) => row.id === paConsume[1])
      if (!found) return json({ error: 'pending_add_not_found' }, 404)
      if (found.consumed_at) return json({ error: 'already_consumed' }, 409)
      found.consumed_at = '2026-01-01T00:00:01Z'
      return json({ id: found.id, consumed_at: found.consumed_at })
    }
    if (url === `/api/v1/rooms/${roomId}/pending-removes` && method === 'GET') {
      return json({ removes: removes.filter((row) => !row.remove_confirmed_at) })
    }
    const removeConsume = url.match(new RegExp(`^/api/v1/rooms/${roomId}/pending-removes/([^/]+)/consume$`))
    if (removeConsume && method === 'POST') {
      consumedRemoves.push(removeConsume[1])
      const found = removes.find((row) => row.id === removeConsume[1])
      if (found) found.remove_confirmed_at = '2026-01-01T00:00:01Z'
      return { ok: true, status: 204, json: async () => ({}) }
    }
    if (url.endsWith('/messages') && method === 'POST') {
      commits.push(body)
      return json({ message_id: `msg-${commits.length}` }, 201)
    }
    if (url === '/api/v1/welcomes' && method === 'GET') {
      return json({ welcomes: welcomes.filter((w) => !w.consumed) })
    }
    const wDetail = url.match(/^\/api\/v1\/welcomes\/([^/]+)$/)
    if (wDetail && method === 'GET') {
      const found = welcomes.find((w) => w.id === wDetail[1])
      return json(found)
    }
    const wConsume = url.match(/^\/api\/v1\/welcomes\/([^/]+)\/consume$/)
    if (wConsume && method === 'POST') {
      const found = welcomes.find((w) => w.id === wConsume[1])
      if (found) found.consumed = true
      return json({ id: wConsume[1], consumed: true })
    }
    return json({}, 404)
  }

  const aliceMls = await createTestCoreCryptoEngine({
    userId: 'alice',
    clientId: aliceClientId,
    transport: createFetchTransport({ fetchFn, token: 'alice-tok', clientId: aliceClientId })
  })
  const bobMls = await createTestCoreCryptoEngine({
    userId: 'bob',
    clientId: bobClientId,
    transport: createFetchTransport({ fetchFn, token: 'bob-tok', clientId: bobClientId })
  })
  return {
    roomId,
    aliceClientId,
    bobClientId,
    fetchFn,
    aliceMls,
    bobMls,
    keyPackages,
    welcomes,
    pendingAdds,
    memberBodies,
    commits,
    removes,
    consumedRemoves,
    botWelcomes
  }
}

test('2-client mls-sync orchestrates CoreCrypto KeyPackage upload, Welcome/Commit, and encrypted messaging', async () => {
  const roomId = 'room-42'
  const harness = await createRelayHarness({ roomId })
  const uploaded = await ensureKeyPackages({
    mls: harness.bobMls,
    meta: createMeta(),
    userId: 'bob',
    clientId: harness.bobClientId,
    token: 'bob-tok',
    minCount: 2,
    fetchFn: harness.fetchFn
  })
  assert.equal(uploaded.uploaded, 2)
  assert.equal(harness.keyPackages.length, 2)

  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  const added = await addMemberByUserId({
    mls: harness.aliceMls,
    roomId,
    targetUserId: 'bob',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.equal(added.added, 1)
  assert.equal(added.epoch, 1)
  assert.equal(harness.commits.length, 1)
  assert.equal(harness.commits[0].content_type, 'commit')
  assert.equal(harness.memberBodies[0].client_id, harness.bobClientId)
  assert.equal(harness.memberBodies[0].user_id, 'bob')

  const joined = await pollAndJoinWelcomes({
    mls: harness.bobMls,
    token: 'bob-tok',
    clientId: harness.bobClientId,
    fetchFn: harness.fetchFn
  })
  assert.equal(joined.length, 1)
  assert.equal(joined[0].roomId, roomId)
  assert.equal(harness.welcomes[0].consumed, true)

  const sealed = await harness.aliceMls.encryptMessage(roomId, 'Secret from Alice to Bob')
  const opened = await harness.bobMls.decryptMessage(roomId, sealed.ciphertext)
  assert.equal(opened.plaintext, 'Secret from Alice to Bob')
})

test('mls-sync applies a queued remove so the removed member leaves the CoreCrypto group', async () => {
  const roomId = 'room-remove'
  const harness = await createRelayHarness({ roomId })
  await ensureKeyPackages({
    mls: harness.bobMls,
    meta: createMeta(),
    userId: 'bob',
    clientId: harness.bobClientId,
    token: 'bob-tok',
    minCount: 1,
    fetchFn: harness.fetchFn
  })
  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  await addMemberByUserId({
    mls: harness.aliceMls,
    roomId,
    targetUserId: 'bob',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  await pollAndJoinWelcomes({
    mls: harness.bobMls,
    token: 'bob-tok',
    clientId: harness.bobClientId,
    fetchFn: harness.fetchFn
  })
  harness.removes.push({ id: 'rm-1', room_id: roomId, target_user_id: 'bob', target_bot_id: null })

  const result = await processPendingRemoves({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(result, { processed: 1, targets: ['bob'] })
  assert.deepEqual(harness.consumedRemoves, ['rm-1'])
  assert.equal(harness.commits.length, 2)
  assert.equal(harness.commits[1].content_type, 'commit')

  const applied = await harness.bobMls.decryptMessage(roomId, harness.commits[1].ciphertext)
  assert.notEqual(applied.kind, 'applicationMessage')
  const sealed = await harness.aliceMls.encryptMessage(roomId, 'after the remove')
  await assert.rejects(() => harness.bobMls.decryptMessage(roomId, sealed.ciphertext))
})

test('processPendingAdds adds a queued user client and consumes after commit', async () => {
  const roomId = 'room-pending'
  const harness = await createRelayHarness({ roomId })
  const bobKp = await harness.bobMls.generateKeyPackage()
  harness.pendingAdds.push({
    id: 'pa-1',
    target_user_id: 'bob',
    target_bot_id: null,
    target_client_id: harness.bobClientId,
    key_package_id: 'kp-bob',
    cipher_suite: 1,
    key_package_data: toBase64(bobKp.serialize()),
    queued_at: '2026-01-01T00:00:00Z'
  })
  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  const result = await processPendingAdds({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(result, { processed: 1, added: 1, targets: [harness.bobClientId] })
  assert.equal(harness.commits.length, 1)
  assert.equal(harness.memberBodies.length, 1)
  assert.equal(harness.memberBodies[0].user_id, 'bob')
  assert.equal(harness.memberBodies[0].client_id, harness.bobClientId)
  assert.equal(harness.memberBodies[0].pending_add_id, 'pa-1')
  assert.equal(harness.pendingAdds[0].consumed_at != null, true)
  assert.equal(await harness.aliceMls.hasClient(roomId, 'bob', harness.bobClientId), true)
})

test('processPendingAdds skips and consumes a client already present in the local MLS group', async () => {
  const roomId = 'room-skip-present'
  const harness = await createRelayHarness({ roomId })
  const bobKp = await harness.bobMls.generateKeyPackage()
  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  await harness.aliceMls.addMember(roomId, bobKp)
  harness.pendingAdds.push({
    id: 'pa-present',
    target_user_id: 'bob',
    target_bot_id: null,
    target_client_id: harness.bobClientId,
    key_package_id: 'kp-bob',
    cipher_suite: 1,
    key_package_data: toBase64(bobKp.serialize())
  })
  const result = await processPendingAdds({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(result, { processed: 1, added: 0, targets: [harness.bobClientId] })
  assert.equal(harness.commits.length, 1, 'only the direct add commit')
  assert.equal(harness.memberBodies.length, 0)
  assert.equal(harness.pendingAdds[0].consumed_at != null, true)
})

test('processPendingAdds replaces an already-present client when repair is requested', async () => {
  const roomId = 'room-repair'
  const harness = await createRelayHarness({ roomId })
  const initialKp = await harness.bobMls.generateKeyPackage()
  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  await harness.aliceMls.addMember(roomId, initialKp)
  assert.equal(await harness.aliceMls.hasClient(roomId, 'bob', harness.bobClientId), true)
  const repairKp = await harness.bobMls.generateKeyPackage()
  harness.pendingAdds.push({
    id: 'pa-repair',
    target_user_id: 'bob',
    target_bot_id: null,
    target_client_id: harness.bobClientId,
    key_package_id: 'kp-repair',
    cipher_suite: 1,
    key_package_data: toBase64(repairKp.serialize()),
    repair: true
  })
  const result = await processPendingAdds({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(result, { processed: 1, added: 1, targets: [harness.bobClientId] })
  assert.equal(harness.commits.length, 3, 'initial add, one remove commit, and one re-add commit')
  assert.equal(harness.memberBodies.length, 1, 'fresh Welcome posted for the re-added client')
  assert.equal(harness.memberBodies[0].client_id, harness.bobClientId)
  assert.equal(await harness.aliceMls.hasClient(roomId, 'bob', harness.bobClientId), true)
})

test('mls-sync adds and removes a bot MLS target through bot welcome and pending remove endpoints', async () => {
  const roomId = 'room-bot'
  const harness = await createRelayHarness({ roomId })
  const botId = 'bot_123'
  const botClientId = `bot-${botId}`
  const botMls = await createTestCoreCryptoEngine({
    userId: botId,
    clientId: botClientId,
    transport: createFetchTransport({ fetchFn: harness.fetchFn, token: 'bot-tok', clientId: botClientId })
  })
  const botKp = await botMls.generateKeyPackage()
  harness.pendingAdds.push({
    id: 'pa-bot',
    target_user_id: null,
    target_bot_id: botId,
    target_client_id: botClientId,
    key_package_id: 'kp-bot',
    cipher_suite: 1,
    key_package_data: toBase64(botKp.serialize()),
    queued_at: '2026-01-01T00:00:00Z'
  })
  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  const added = await processPendingAdds({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(added, { processed: 1, added: 1, targets: [botClientId] })
  assert.equal(harness.memberBodies.length, 0)
  assert.equal(harness.botWelcomes.length, 1)
  assert.equal(harness.botWelcomes[0].botId, botId)
  assert.equal(harness.botWelcomes[0].body.client_id, botClientId)
  assert.equal(harness.botWelcomes[0].body.pending_add_id, 'pa-bot')
  assert.equal(await harness.aliceMls.hasClient(roomId, botId, botClientId), true)

  const botWelcome = new botMls.module.Welcome(
    Uint8Array.from(atob(harness.botWelcomes[0].body.welcome_data), (char) => char.charCodeAt(0))
  )
  await botMls.joinFromWelcome(roomId, botWelcome)
  const sealed = await harness.aliceMls.encryptMessage(roomId, 'hello bot')
  const opened = await botMls.decryptMessage(roomId, sealed.ciphertext)
  assert.equal(opened.plaintext, 'hello bot')

  const repairedKp = await botMls.generateKeyPackage()
  harness.pendingAdds.push({
    id: 'pa-bot-repair',
    target_user_id: null,
    target_bot_id: botId,
    target_client_id: botClientId,
    key_package_id: 'kp-bot-repair',
    cipher_suite: 1,
    key_package_data: toBase64(repairedKp.serialize()),
    repair: true,
    queued_at: '2026-01-01T00:00:01Z'
  })
  const repaired = await processPendingAdds({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(repaired, { processed: 1, added: 1, targets: [botClientId] })
  assert.equal(harness.botWelcomes.length, 2)
  assert.equal(harness.commits.length, 3, 'bot add, repair remove, repair add')
  assert.equal(await harness.aliceMls.hasClient(roomId, botId, botClientId), true)

  harness.removes.push({
    id: 'rm-bot',
    room_id: roomId,
    target_user_id: null,
    target_bot_id: botId,
    target_client_id: botClientId
  })
  const removed = await processPendingRemoves({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'alice',
    clientId: harness.aliceClientId,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(removed, { processed: 1, targets: [botId] })
  assert.equal(harness.commits.length, 4)
  assert.equal(await harness.aliceMls.hasClient(roomId, botId, botClientId), false)
  const after = await harness.aliceMls.encryptMessage(roomId, 'after bot remove')
  await assert.rejects(() => botMls.decryptMessage(roomId, after.ciphertext))
})

test('processPendingRemoves removes only the targeted client leaf', async () => {
  const roomId = 'room-client-remove'
  const aliceClientId = 'alice-device-123456'
  const bobAClient = 'bob-client-a-1234'
  const bobBClient = 'bob-client-b-1234'
  const harness = await createRelayHarness({ roomId, aliceClientId, bobClientId: bobBClient })
  const bobBMls = harness.bobMls
  const bobAMls = await createTestCoreCryptoEngine({
    userId: 'bob',
    clientId: bobAClient,
    transport: createFetchTransport({ fetchFn: harness.fetchFn, token: 'bob-a-tok', clientId: bobAClient })
  })
  const kpA = await bobAMls.generateKeyPackage()
  const kpB = await bobBMls.generateKeyPackage()
  await createEncryptedRoomGroup({ mls: harness.aliceMls, roomId, userId: 'alice' })
  const addedA = await harness.aliceMls.addMember(roomId, kpA)
  await joinWelcome(bobAMls, roomId, addedA)
  const addedB = await harness.aliceMls.addMember(roomId, kpB)
  await joinWelcome(bobBMls, roomId, addedB)
  await bobAMls.decryptMessage(roomId, addedB.commit)
  harness.removes.push({
    id: 'rm-client-a',
    room_id: roomId,
    target_user_id: 'bob',
    target_bot_id: null,
    target_client_id: bobAClient
  })
  const result = await processPendingRemoves({
    mls: harness.aliceMls,
    roomId,
    selfUserId: 'bob',
    clientId: bobBClient,
    token: 'alice-tok',
    fetchFn: harness.fetchFn
  })
  assert.deepEqual(result, { processed: 1, targets: ['bob'] })
  assert.equal(harness.commits.at(-1).content_type, 'commit')
  await bobAMls.decryptMessage(roomId, harness.commits.at(-1).ciphertext)
  await bobBMls.decryptMessage(roomId, harness.commits.at(-1).ciphertext)
  const sealed = await harness.aliceMls.encryptMessage(roomId, 'only bob b reads this')
  await assert.rejects(() => bobAMls.decryptMessage(roomId, sealed.ciphertext))
  const opened = await bobBMls.decryptMessage(roomId, sealed.ciphertext)
  assert.equal(opened.plaintext, 'only bob b reads this')
})
