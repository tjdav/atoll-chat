import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defineExtension, ExtensionRegistry, validateLink } from '../src/index.js'

const chatExt = () => defineExtension({
  id: 'core.chat',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Chat',
  rail: { icon: { name: 'chat' }, order: 10 },
  list: { route: 'chats', component: 'chat-list', title: 'Chats' },
  detail: {
    route: 'chat',
    component: 'chat-detail',
    title: 'Chat',
    slots: { 'composer.attachMenu': { multiple: true }, roomBanner: { multiple: false } }
  },
  overlays: [
    { route: 'room-settings', component: 'room-settings', title: 'Room Settings' }
  ],
  emits: [{ event: 'chat:room-selected', schema: { roomId: 'string' } }],
  publicEvents: [{ event: 'chat:composer-insert', schema: { text: 'string' }, handler: () => {} }],
  commands: [{ name: 'roll', description: 'Roll dice', handler: () => ({ type: 'local_message', content: '6' }) }]
})

test('ExtensionRegistry resolves detail, list, and overlay routes and verifies component ownership', () => {
  const registry = new ExtensionRegistry()
  const chat = chatExt()
  const rss = defineExtension({
    id: 'vendor.rss',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'RSS',
    rail: { icon: { name: 'rss' }, order: 20 },
    detail: { route: 'rss-item', component: 'x-rss-detail', title: 'RSS' },
    slots: [{ slot: 'chat.composer.attachMenu', component: 'x-rss-btn', order: 5 }]
  })

  registry.add(chat)
  registry.add(rss)

  assert.equal(registry.ownerOfRoute('chat')?.id, 'core.chat')
  assert.equal(registry.ownerOfRoute('chats')?.id, 'core.chat')
  assert.equal(registry.ownerOfRoute('room-settings')?.id, 'core.chat')
  assert.equal(registry.resolveRoute('room-settings')?.surface, 'overlay')
  assert.equal(registry.resolveRoute('chats')?.surface, 'list')
  assert.equal(registry.resolveRoute('chat')?.surface, 'detail')

  assert.equal(registry.ownsComponent('core.chat', 'room-settings'), true)
  assert.equal(registry.ownsComponent('vendor.rss', 'x-rss-btn'), true)
  assert.equal(registry.ownsComponent('vendor.rss', 'chat-detail'), false)
  assert.equal(registry.ownsComponent('core.chat', 'x-rss-btn'), false)
})

test('rail placement defaults to top, accepts bottom, and rejects other values', () => {
  const make = (id, short, extra = {}) => defineExtension({
    id,
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'Notes',
    rail: { icon: { name: 'notes' }, order: 20, ...extra },
    detail: { route: `${short}-view`, component: `x-${short}-view`, title: 'Notes' }
  })
  const top = make('vendor.notes-top', 'notes-top')
  assert.equal(top.rail.placement, 'top')

  const bottom = make('vendor.notes-bottom', 'notes-bottom', { placement: 'bottom' })
  assert.equal(bottom.rail.placement, 'bottom')

  assert.throws(() => make('vendor.notes-side', 'notes-side', { placement: 'side' }), /rail\.placement/)
})

test('validateLink catches overlay route collisions and derived settings command collisions', () => {
  const reg1 = new ExtensionRegistry()
  reg1.add(chatExt())
  reg1.add(defineExtension({
    id: 'vendor.clash',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'room-settings', component: 'x-clash-view', title: 'Clash' }
  }))
  assert.throws(() => validateLink(reg1), /Route collision.*room-settings/)

  // Derived settings command 'roll' collides with core.chat's /roll
  const reg2 = new ExtensionRegistry()
  reg2.add(chatExt())
  reg2.add(defineExtension({
    id: 'vendor.roll',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'Roll',
    detail: { route: 'roll-view', component: 'x-roll-view', title: 'Roll' },
    settings: [{ key: 'sides', type: 'number', label: 'Sides' }]
  }))
  assert.throws(() => validateLink(reg2), /Command collision.*roll/)
})

test('validateLink validates multi-segment slots and trigger event matching', () => {
  const reg = new ExtensionRegistry()
  reg.add(chatExt())
  reg.add(defineExtension({
    id: 'vendor.notes',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'notes', component: 'x-notes-view', title: 'Notes' },
    slots: [{ slot: 'chat.composer.attachMenu', component: 'x-notes-btn', order: 1 }],
    triggers: [{ id: 't1', event: 'chat:room-selected', handler: () => {} }]
  }))
  assert.doesNotThrow(() => validateLink(reg))

  const regBad = new ExtensionRegistry()
  regBad.add(defineExtension({
    id: 'vendor.orphan',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'orphan', component: 'x-orphan-view', title: 'Orphan' },
    triggers: [{ id: 't1', event: 'ghost:event', handler: () => {} }]
  }))
  assert.throws(() => validateLink(regBad), /Unmatched event listener.*ghost:event/)
})
