import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defineExtension, EXTENSION_API_VERSION } from '../src/index.js'

const baseExt = (overrides = {}) => ({
  id: 'vendor.rss',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'RSS',
  detail: {
    route: 'rss-item',
    component: 'x-rss-detail',
    title: 'RSS Item'
  },
  ...overrides
})

test('defineExtension normalizes defaults including overlays, commands, settings, triggers, domains', () => {
  const ext = defineExtension(baseExt())
  assert.equal(ext._sdkApiVersion, EXTENSION_API_VERSION)
  assert.deepEqual(ext.permissions, [])
  assert.deepEqual(ext.domains, [])
  assert.deepEqual(ext.overlays, [])
  assert.deepEqual(ext.commands, [])
  assert.deepEqual(ext.settings, [])
  assert.deepEqual(ext.triggers, [])
  assert.equal('preferences' in ext, false)
})

test('defineExtension rejects deprecated v1 preferences field', () => {
  assert.throws(
    () => defineExtension(baseExt({ preferences: [{ key: 'theme', type: 'string' }] })),
    /deprecated.*settings/i
  )
})

test('defineExtension validates hostApi compatibility', () => {
  assert.doesNotThrow(() => defineExtension(baseExt({ hostApi: '^1.0' })))
  assert.doesNotThrow(() => defineExtension(baseExt({ hostApi: '1.0.0' })))
  assert.throws(() => defineExtension(baseExt({ hostApi: '^2.0' })), /incompatible/)
  assert.throws(() => defineExtension(baseExt({ hostApi: 'not-a-version' })), /not a valid version range/)
})

test('defineExtension validates overlays and enforces third-party component tag prefix', () => {
  const ext = defineExtension(baseExt({
    overlays: [{ route: 'rss-settings', component: 'x-rss-settings', title: 'RSS Settings' }]
  }))
  assert.equal(ext.overlays.length, 1)
  assert.deepEqual(ext.overlays[0].surfaces, ['overlay'])

  assert.throws(
    () => defineExtension(baseExt({
      overlays: [{ route: 'rss-settings', component: 'wrong-tag', title: 'Bad' }]
    })),
    /must start with 'x-rss-'/
  )
})

test('defineExtension accepts multi-segment dotted slot targets', () => {
  const ext = defineExtension(baseExt({
    slots: [{ slot: 'chat.composer.attachMenu', component: 'x-rss-attach', order: 10 }]
  }))
  assert.equal(ext.slots[0].slot, 'chat.composer.attachMenu')
})

test('defineExtension validates unified 12-type settings, file room-scope, options, and hidden keys', () => {
  const ext = defineExtension(baseExt({
    settings: [
      { key: 'feedUrl', type: 'text', label: 'Feed URL' },
      { key: 'apiKey', type: 'secret', label: 'API Key' },
      { key: 'mode', type: 'select', label: 'Mode', options: ['fast', 'full'] },
      { key: 'upload', type: 'file', label: 'Room file', scope: 'room' },
      { key: 'internalCursor', type: 'number', hidden: true }
    ]
  }))
  assert.equal(ext.settings.length, 5)
  assert.equal(ext.settings[0].scope, 'user')
  assert.equal(ext.settings[4].hidden, true)

  assert.throws(
    () => defineExtension(baseExt({ settings: [{ key: 'upload', type: 'file', label: 'Bad' }] })),
    /scope: 'room'/
  )
  assert.throws(
    () => defineExtension(baseExt({ settings: [{ key: 'mode', type: 'select', label: 'Mode' }] })),
    /non-empty options array/
  )
  assert.throws(
    () => defineExtension(baseExt({ settings: [{ key: '_secret', type: 'text', label: 'Bad' }] })),
    /cannot start with '_'/
  )
  assert.throws(
    () => defineExtension(baseExt({ settings: [{ key: 'app:theme', type: 'text', label: 'Bad' }] })),
    /reserved prefix 'app:'/
  )
  assert.throws(
    () => defineExtension(baseExt({ settings: [{ key: 'missingLabel', type: 'text' }] })),
    /non-empty label/
  )
})

test('defineExtension validates commands and blocks core command collisions', () => {
  const ext = defineExtension(baseExt({
    commands: [{
      name: 'fetch-feed',
      description: 'Fetch RSS feed',
      args: [{ type: 'number', description: 'Limit' }],
      handler: () => ({ type: 'none' })
    }]
  }))
  assert.equal(ext.commands[0].name, 'fetch-feed')

  assert.throws(
    () => defineExtension(baseExt({
      commands: [{ name: 'help', handler: () => {} }]
    })),
    /collides with a core command/
  )
  assert.throws(
    () => defineExtension(baseExt({
      commands: [{ name: 'bad-arg', args: [{ type: 'object' }], handler: () => {} }]
    })),
    /invalid arg type/
  )
})

test('defineExtension validates domains and triggers', () => {
  const ext = defineExtension(baseExt({
    domains: ['api.example.com', '*.feeds.org'],
    triggers: [{ id: 'onRoom', event: 'chat:room-selected', filter: () => true, handler: () => {} }]
  }))
  assert.deepEqual(ext.domains, ['api.example.com', '*.feeds.org'])
  assert.equal(ext.triggers.length, 1)

  assert.throws(
    () => defineExtension(baseExt({ domains: ['https://bad-url.com'] })),
    /invalid domain/
  )
  assert.throws(
    () => defineExtension(baseExt({ triggers: [{ id: 't1', event: 'bad_event' }] })),
    /invalid event name/
  )
})
