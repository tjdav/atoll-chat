import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ROUTE_SNAPSHOT_KEY,
  clearRouteSnapshot,
  hasExplicitRoute,
  normalizeOwner,
  normalizeScrollSnapshot,
  normalizeScrollState,
  readRouteSnapshot,
  routeKey,
  snapshotOwnerMatches,
  stableRouteOf,
  isActiveCallRoute,
  isTransientRoute,
  writeRouteSnapshot
} from '../src/lib/navigation/route-snapshot.js'

const memoryStorage = () => {
  const values = new Map()
  return {
    values,
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) }
  }
}

test('hasExplicitRoute only treats reserved route keys as explicit', () => {
  assert.equal(hasExplicitRoute(''), false)
  assert.equal(hasExplicitRoute('?tab=profile'), false)
  assert.equal(hasExplicitRoute('?rail='), false)
  assert.equal(hasExplicitRoute('?rail=core.chat'), true)
  assert.equal(hasExplicitRoute('?id=room-1'), true)
  assert.equal(hasExplicitRoute('?overlay=room-settings'), true)
})

test('stable routes strip overlays and compare params independent of key order', () => {
  const stable = stableRouteOf({
    rail: 'core.settings',
    list: 'settings',
    detail: 'settings-section',
    overlay: 'settings-password',
    id: 'account',
    params: { b: '2', a: 1 }
  })
  assert.equal(stable.overlay, null)
  assert.deepEqual(stable.params, { b: '2', a: '1' })
  assert.equal(routeKey({ ...stable, params: { a: '1', b: '2' } }), routeKey(stable))
  assert.equal(isTransientRoute({ rail: 'core.settings', overlay: 'settings-password' }), true)
  assert.equal(isActiveCallRoute({ rail: 'core.calls', detail: 'call', id: 'c1' }), true)
  assert.equal(isTransientRoute({ rail: 'core.calls', detail: 'call', id: 'c1' }), true)
  assert.equal(isActiveCallRoute({ rail: 'core.calls', list: 'calls', detail: 'call' }), false)
  assert.equal(isTransientRoute({ rail: 'core.calls', list: 'calls', detail: 'call' }), false)
  assert.equal(isTransientRoute({ rail: 'core.chat', detail: 'chat', id: 'r1' }), false)
})

test('scroll normalization validates chat, item and offset entries', () => {
  assert.deepEqual(normalizeScrollState({
    type: 'chat',
    atBottom: false,
    anchorMessageId: 'm1',
    anchorLocalId: null,
    anchorOffset: 12.4,
    anchorTimestamp: '1700000000000',
    pageSize: 900
  }), {
    type: 'chat',
    atBottom: false,
    anchorMessageId: 'm1',
    anchorLocalId: null,
    anchorOffset: 12.4,
    anchorTimestamp: 1700000000000,
    pageSize: 500
  })

  assert.deepEqual(normalizeScrollState({
    type: 'item',
    attr: 'data-room-id',
    value: 'room-1',
    offset: -18,
    top: 240
  }), {
    type: 'item',
    attr: 'data-room-id',
    value: 'room-1',
    offset: -18,
    top: 240
  })
  assert.equal(normalizeScrollState({ type: 'item', attr: 'data-evil', value: 'x' }), null)
  assert.equal(normalizeScrollState({ type: 'item', attr: 'data-room-id', value: '' }), null)
  assert.deepEqual(normalizeScrollState({ type: 'offset', top: -10 }), { type: 'offset', top: 0 })
  assert.deepEqual(normalizeScrollSnapshot({ list: { type: 'offset', top: 10 }, detail: { type: 'bad' } }), {
    list: { type: 'offset', top: 10 }
  })
})

test('route snapshots round-trip, validate owners and can be cleared', () => {
  const storage = memoryStorage()
  const snapshot = {
    owner: { userId: 'user-1', instance: 'http://127.0.0.1:4174' },
    route: { rail: 'core.chat', list: 'chats', detail: 'chat', id: 'room-1', params: { a: '1' } },
    scroll: {
      list: { type: 'item', attr: 'data-room-id', value: 'room-1', offset: 8, top: 0 },
      detail: { type: 'chat', atBottom: false, anchorMessageId: 'm1', anchorOffset: 44, pageSize: 100 }
    }
  }
  assert.equal(writeRouteSnapshot(snapshot, storage), true)
  const restored = readRouteSnapshot(storage)
  assert.equal(restored.version, 1)
  assert.deepEqual(restored.owner, snapshot.owner)
  assert.equal(restored.route.overlay, null)
  assert.equal(restored.route.id, 'room-1')
  assert.equal(restored.scroll.detail.type, 'chat')
  assert.equal(snapshotOwnerMatches(restored, { userId: 'user-1', instance: 'http://127.0.0.1:4174' }), true)
  assert.equal(snapshotOwnerMatches(restored, { userId: 'user-2', instance: 'http://127.0.0.1:4174' }), false)
  assert.equal(snapshotOwnerMatches(restored, { userId: 'user-1', instance: 'https://other.example' }), false)

  assert.equal(clearRouteSnapshot(storage), true)
  assert.equal(storage.values.has(ROUTE_SNAPSHOT_KEY), false)
  assert.equal(readRouteSnapshot(storage), null)
})

test('malformed or incompatible snapshots are ignored', () => {
  assert.equal(readRouteSnapshot(null), null)
  const storage = memoryStorage()
  const throwing = { getItem() { throw new Error('blocked') } }
  assert.equal(readRouteSnapshot(throwing), null)

  storage.setItem(ROUTE_SNAPSHOT_KEY, '{bad json')
  assert.equal(readRouteSnapshot(storage), null)

  storage.setItem(ROUTE_SNAPSHOT_KEY, JSON.stringify({ version: 2, owner: { userId: 'u', instance: 'i' }, route: { rail: 'core.chat' } }))
  assert.equal(readRouteSnapshot(storage), null)

  storage.setItem(ROUTE_SNAPSHOT_KEY, JSON.stringify({ version: 1, owner: { userId: '', instance: 'i' }, route: { rail: 'core.chat' } }))
  assert.equal(readRouteSnapshot(storage), null)

  storage.setItem(ROUTE_SNAPSHOT_KEY, JSON.stringify({ version: 1, owner: { userId: 'u', instance: 'i' }, route: null }))
  assert.equal(readRouteSnapshot(storage), null)

  assert.equal(writeRouteSnapshot({ owner: null, route: { rail: 'core.chat' } }, storage), false)
  assert.equal(writeRouteSnapshot({ owner: { userId: 'u', instance: 'i' }, route: null }, storage), false)
  const blocked = { setItem() { throw new Error('quota') } }
  assert.equal(writeRouteSnapshot({ owner: { userId: 'u', instance: 'i' }, route: { rail: 'core.chat' } }, blocked), false)
  assert.equal(clearRouteSnapshot({ removeItem() { throw new Error('blocked') } }), false)
  assert.equal(normalizeOwner(null), null)
})
