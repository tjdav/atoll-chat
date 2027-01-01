import assert from 'node:assert/strict'
import { test } from 'node:test'

import callPlugin from '../src/plugins/call-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { getActiveInstance } from '../src/lib/instance.js'
import {
  CALL_HISTORY_LIMIT,
  callHistoryMetaKey,
  mergeCallHistory,
  normalizeCallHistoryEntry,
  parseCallHistory,
  serializeCallHistory
} from '../src/lib/calls/history.js'
import { testContext } from './helpers/context.js'

const makeHistoryStorage = () => {
  const databases = new Map()
  const open = (userId) => {
    if (!databases.has(userId)) {
      const values = new Map()
      const meta = {
        get: async (key) => values.get(key) ?? null,
        set: async (key, value) => {
          values.set(key, String(value))
          return value
        },
        remove: async (key) => values.delete(key),
        all: async () => [...values.entries()].map(([key, value]) => ({ key, value }))
      }
      databases.set(userId, {
        values,
        meta,
        sqlite: {
          userId,
          meta,
          repos: { rooms: { get: async () => null } }
        }
      })
    }
    return databases.get(userId)
  }
  return {
    databases,
    storage: {
      openSqlite: async (userId) => open(userId).sqlite,
      open: async (userId) => open(userId).sqlite,
      close: async () => {},
      remove: async (userId) => { databases.delete(userId) }
    }
  }
}

const createCallApi = async (overrides = {}) => {
  const factory = await callPlugin.client.context(testContext({}))
  return factory(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    ...overrides
  }))
}

test('call history persistence keeps only display metadata and recovers interrupted calls', () => {
  assert.equal(callHistoryMetaKey(' HTTPS://ONE.ATOLL.CHAT '), 'calls.history.v1:https://one.atoll.chat')
  assert.equal(callHistoryMetaKey(''), 'calls.history.v1:default')

  const normalized = normalizeCallHistoryEntry({
    callId: 'call-1',
    roomId: 'room-1',
    roomName: ' Lounge ',
    callerName: ' Alice ',
    mode: 'video',
    direction: 'incoming',
    status: 'missed',
    durationSec: -4,
    startedAt: '100',
    endedAt: '200',
    fromServer: true,
    participants: ['u1', 'u2'],
    clientIdsByUser: new Map([['u1', new Set(['c1'])]]),
    callKey: 'secret'
  })
  assert.deepEqual(normalized, {
    callId: 'call-1',
    roomId: 'room-1',
    roomName: 'Lounge',
    callerName: 'Alice',
    mode: 'video',
    direction: 'incoming',
    status: 'missed',
    durationSec: 0,
    startedAt: 100,
    endedAt: 200,
    fromServer: true
  })
  assert.equal(normalizeCallHistoryEntry({ status: 'ended' }), null)

  const raw = serializeCallHistory([{
    callId: 'active-1',
    roomId: 'room-1',
    roomName: 'Lounge',
    mode: 'voice',
    direction: 'outgoing',
    status: 'active',
    startedAt: 1234,
    durationSec: 0,
    participants: ['u1'],
    clientIdsByUser: new Map()
  }])
  assert.equal(raw.includes('participants'), false)
  const parsed = parseCallHistory(raw)
  assert.equal(parsed.recovered, true)
  assert.equal(parsed.entries[0].status, 'ended')
  assert.equal(parsed.entries[0].durationSec, 0)
  assert.equal(parsed.entries[0].endedAt, 1234)
  assert.deepEqual(parseCallHistory('{oops'), { entries: [], recovered: false })
})

test('call history merge prefers terminal and server lifecycle fields while preserving local metadata', () => {
  const merged = mergeCallHistory([
    {
      callId: 'active-local',
      roomId: 'r1',
      roomName: 'Lounge',
      callerName: 'Alice',
      mode: 'voice',
      direction: 'outgoing',
      status: 'active',
      startedAt: 300,
      durationSec: 0
    },
    {
      callId: 'ended-local',
      roomId: 'r1',
      roomName: 'Lounge',
      callerName: 'Alice',
      mode: 'voice',
      direction: 'outgoing',
      status: 'ended',
      startedAt: 200,
      durationSec: 5
    },
    {
      callId: 'local-ended-stale-server',
      roomId: 'r1',
      roomName: 'Lounge',
      mode: 'voice',
      direction: 'outgoing',
      status: 'ended',
      startedAt: 250,
      durationSec: 12
    },
    {
      callId: 'missed-local',
      roomId: 'r1',
      roomName: 'Lounge',
      mode: 'video',
      direction: 'incoming',
      status: 'missed',
      startedAt: 100,
      durationSec: 0
    }
  ], [
    {
      callId: 'active-local',
      roomId: 'r1',
      roomName: 'Renamed',
      mode: 'video',
      direction: 'outgoing',
      status: 'ended',
      startedAt: 300,
      endedAt: 360,
      durationSec: 60,
      fromServer: true
    },
    {
      callId: 'ended-local',
      roomId: 'r1',
      roomName: null,
      mode: 'video',
      direction: 'outgoing',
      status: 'ended',
      startedAt: 190,
      endedAt: 250,
      durationSec: 60,
      fromServer: true
    },
    {
      callId: 'local-ended-stale-server',
      roomId: 'r1',
      roomName: 'Lounge',
      mode: 'voice',
      direction: 'outgoing',
      status: 'active',
      startedAt: 250,
      durationSec: 0,
      fromServer: true
    },
    {
      callId: 'missed-local',
      roomId: 'r1',
      roomName: 'Lounge',
      mode: 'video',
      direction: 'incoming',
      status: 'ended',
      startedAt: 100,
      endedAt: 110,
      durationSec: 0,
      fromServer: true
    },
    {
      callId: 'server-only',
      roomId: 'r2',
      roomName: 'Ops',
      mode: 'voice',
      direction: 'incoming',
      status: 'ended',
      startedAt: 50,
      endedAt: 80,
      durationSec: 30,
      fromServer: true
    }
  ])
  assert.deepEqual(merged.map((entry) => entry.callId), [
    'active-local',
    'local-ended-stale-server',
    'ended-local',
    'missed-local',
    'server-only'
  ])
  const activeLocal = merged.find((entry) => entry.callId === 'active-local')
  assert.equal(activeLocal.status, 'ended')
  assert.equal(activeLocal.durationSec, 60)
  assert.equal(activeLocal.endedAt, 360)
  assert.equal(activeLocal.roomName, 'Renamed')
  assert.equal(activeLocal.callerName, 'Alice')

  const endedLocal = merged.find((entry) => entry.callId === 'ended-local')
  assert.equal(endedLocal.status, 'ended')
  assert.equal(endedLocal.durationSec, 60)
  assert.equal(endedLocal.startedAt, 190)
  assert.equal(endedLocal.roomName, 'Lounge')
  assert.equal(endedLocal.callerName, 'Alice')

  const staleServer = merged.find((entry) => entry.callId === 'local-ended-stale-server')
  assert.equal(staleServer.status, 'ended')
  assert.equal(staleServer.durationSec, 12)

  const missed = merged.find((entry) => entry.callId === 'missed-local')
  assert.equal(missed.status, 'missed')
  assert.equal(missed.direction, 'incoming')
})

test('call history merge caps persisted rows to the newest 200', () => {
  const entries = Array.from({ length: CALL_HISTORY_LIMIT + 25 }, (_, index) => ({
    callId: `call-${index}`,
    roomId: 'r1',
    roomName: 'Lounge',
    mode: 'voice',
    direction: 'outgoing',
    status: 'ended',
    startedAt: index,
    durationSec: 1
  }))
  const merged = mergeCallHistory([], entries)
  assert.equal(merged.length, CALL_HISTORY_LIMIT)
  assert.equal(merged[0].callId, `call-${CALL_HISTORY_LIMIT + 24}`)
  assert.equal(merged.at(-1).callId, 'call-25')
})

test('call plugin persists history across reloads, recovers active calls, and isolates users', async () => {
  const { storage, databases } = makeHistoryStorage()
  const api1 = await createCallApi({ storage })
  await api1.historyReady()

  await api1.start('room-a', 'voice', { callId: 'call-1', roomName: 'Lounge', callerName: 'Alice' })
  await api1.end()
  api1.receiveIncoming({ callId: 'call-2', roomId: 'room-a', roomName: 'Lounge', callerName: 'Bob', mode: 'video' })
  api1.declineIncoming({ reason: 'missed' })
  await api1.start('room-b', 'voice', { callId: 'call-3', roomName: 'Ops', callerName: 'Carol' })
  await api1.historyReady()

  const key = callHistoryMetaKey(getActiveInstance() || globalThis.location?.origin || 'default')
  const raw = databases.get('u1').values.get(key)
  assert.equal(raw.includes('callKey'), false)
  assert.equal(raw.includes('participants'), false)

  const api2 = await createCallApi({ storage })
  await api2.historyReady()
  const history = api2.history()
  assert.deepEqual(history.map((entry) => entry.callId), ['call-3', 'call-2', 'call-1'])
  assert.deepEqual(history.map((entry) => entry.status), ['ended', 'missed', 'ended'])
  assert.equal(history[0].durationSec, 0)
  assert.equal(history[2].roomName, 'Lounge')
  assert.equal(history[2].callerName, 'Alice')
  assert.equal(JSON.parse(databases.get('u1').values.get(key)).find((entry) => entry.callId === 'call-3').status, 'ended')

  const otherUser = await createCallApi({
    storage,
    auth: { session: () => ({ user_id: 'u2' }) }
  })
  await otherUser.historyReady()
  assert.deepEqual(otherUser.history(), [])
  assert.equal(databases.has('u2'), true)
})

test('call plugin stores history under the active instance origin', async () => {
  const { storage, databases } = makeHistoryStorage()
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const setInstance = (origin) => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => key === 'atoll_instance_origin' ? origin : null,
        setItem: () => {},
        removeItem: () => {}
      }
    })
  }
  try {
    setInstance('https://one.atoll.chat')
    const one = await createCallApi({
      storage,
      auth: { session: () => ({ user_id: 'u1' }) }
    })
    await one.start('room-1', 'voice', { callId: 'one-call', roomName: 'One' })
    await one.end()
    await one.historyReady()

    setInstance('https://two.atoll.chat')
    const two = await createCallApi({
      storage,
      auth: { session: () => ({ user_id: 'u1' }) }
    })
    await two.historyReady()
    assert.deepEqual(two.history(), [])
    await two.start('room-2', 'voice', { callId: 'two-call', roomName: 'Two' })
    await two.end()
    await two.historyReady()

    setInstance('https://one.atoll.chat')
    const oneAgain = await createCallApi({
      storage,
      auth: { session: () => ({ user_id: 'u1' }) }
    })
    await oneAgain.historyReady()
    assert.deepEqual(oneAgain.history().map((entry) => entry.callId), ['one-call'])
    assert.equal(databases.get('u1').values.has(callHistoryMetaKey('https://one.atoll.chat')), true)
    assert.equal(databases.get('u1').values.has(callHistoryMetaKey('https://two.atoll.chat')), true)
  } finally {
    if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage)
    else delete globalThis.localStorage
  }
})

test('call plugin loads server history for all known rooms with bounded concurrency', async () => {
  const { storage } = makeHistoryStorage()
  const originalFetch = globalThis.fetch
  const fetchedUrls = []
  let inFlight = 0
  let maxInFlight = 0
  globalThis.fetch = async (url) => {
    const href = String(url)
    fetchedUrls.push(href)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight -= 1
    if (href === '/api/v1/rooms/r1/calls') {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          call_id: 'server-1',
          room_id: 'r1',
          initiator_id: 'u2',
          started_at: '2026-12-24T10:00:00Z',
          ended_at: '2026-12-24T10:01:00Z',
          mode: 'video',
          active: false
        }]
      }
    }
    if (href === '/api/v1/rooms/r2/calls') {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          call_id: 'server-2',
          room_id: 'r2',
          initiator_id: 'u1',
          started_at: '2026-12-24T11:00:00Z',
          ended_at: '2026-12-24T11:00:30Z',
          mode: 'voice',
          active: false
        }]
      }
    }
    if (href === '/api/v1/rooms/r3/calls') {
      return { ok: false, status: 500, json: async () => ({}) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  setSessionToken('session-token')
  try {
    const api = await createCallApi({
      storage,
      auth: { session: () => ({ user_id: 'u1' }) },
      i18n: { t: () => 'Room' },
      chat: {
        listRooms: async () => [
          { id: 'r1', name: 'One' },
          { id: 'r2', name: 'Two' },
          { id: 'r3', name: 'Three' }
        ],
        cachedRoomName: async (roomId) => ({ r1: 'One', r2: 'Two', r3: 'Three' }[roomId] ?? null),
        roomMetadata: async () => null,
        refreshRoomMetadata: async () => null
      }
    })
    await api.historyReady()
    api.receiveIncoming({ callId: 'local-missed', roomId: 'r1', roomName: 'One', mode: 'voice' })
    api.declineIncoming({ reason: 'missed' })
    api.receiveIncoming({ callId: 'left-room', roomId: 'gone', roomName: 'Gone', mode: 'voice' })
    api.declineIncoming({ reason: 'declined' })
    await api.historyReady()

    const fetched = await api.loadAllServerHistory({ concurrency: 2 })
    assert.equal(fetched.length, 2)
    assert.ok(maxInFlight <= 2)
    assert.deepEqual(fetchedUrls.slice(0, 3).sort(), [
      '/api/v1/rooms/r1/calls',
      '/api/v1/rooms/r2/calls',
      '/api/v1/rooms/r3/calls'
    ])
    assert.equal(fetchedUrls.includes('/api/v1/rooms/gone/calls'), false)

    const history = api.history()
    assert.equal(history.filter((entry) => entry.callId === 'server-1').length, 1)
    assert.equal(history.find((entry) => entry.callId === 'server-1').durationSec, 60)
    assert.equal(history.find((entry) => entry.callId === 'server-1').roomName, 'One')
    assert.equal(history.find((entry) => entry.callId === 'server-2').durationSec, 30)
    assert.equal(history.find((entry) => entry.callId === 'local-missed').status, 'missed')
    assert.equal(history.find((entry) => entry.callId === 'left-room').status, 'declined')
    await api.historyReady()

    const reloaded = await createCallApi({
      storage,
      auth: { session: () => ({ user_id: 'u1' }) }
    })
    await reloaded.historyReady()
    assert.equal(reloaded.history().some((entry) => entry.callId === 'server-1'), true)
    assert.equal(reloaded.history().find((entry) => entry.callId === 'local-missed').status, 'missed')
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
  }
})
