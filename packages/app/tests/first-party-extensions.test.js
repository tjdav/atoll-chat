import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildVocabulary,
  ExtensionRegistry,
  ExtensionRuntime,
  validateExtensionShape,
  validateLink
} from '@atoll/extend'

import { extensions } from '../src/extensions/index.js'
import { resolveHostServices } from '../src/lib/extensions/host-services.js'
import storeActionsPlugin from '../src/plugins/store-actions-plugin.js'
import { createFrameworkStore } from './helpers/store.js'
import commandPlugin from '../src/plugins/command-plugin.js'

test('all bundled extensions pass Phase 1 shape validation and Phase 2 link validation with zero warnings', () => {
  assert.equal(extensions.length, 11)
  const registry = new ExtensionRegistry()
  for (const ext of extensions) {
    validateExtensionShape(ext)
    registry.add(ext)
  }
  const { warnings } = validateLink(registry)
  assert.deepEqual(warnings, [])

  const ids = registry.list().map((e) => e.id)
  assert.deepEqual(ids, [
    'core.chat',
    'core.media',
    'core.links',
    'core.calls',
    'core.hangouts',
    'core.settings',
    'core.profile',
    'core.join',
    'core.admin',
    'core.bots',
    'dev.atoll.recipes.operator-console'
  ])
})

test('rail extensions sort by rail.order and core.admin is gated by user.isAdmin', () => {
  const registry = new ExtensionRegistry()
  for (const ext of extensions) registry.add(ext)

  assert.deepEqual(
    registry.byRailOrder().map((e) => e.id),
    ['core.chat', 'core.media', 'core.links', 'core.calls', 'core.bots', 'core.settings', 'core.admin', 'dev.atoll.recipes.operator-console']
  )
  assert.equal(registry.get('core.settings').rail.placement, 'bottom')
  assert.equal(registry.get('core.admin').rail.placement, 'bottom')
  assert.equal(registry.get('core.chat').rail.placement, 'top')
  assert.equal(registry.get('dev.atoll.recipes.operator-console').rail.placement, 'top')

  const store = storeActionsPlugin.client.context(testContext({ store: createFrameworkStore({ user: null }) }))(testContext({}))
  const runtime = new ExtensionRuntime({
    registry,
    services: resolveHostServices(testContext({ storeActions: store }))
  })

  const adminExt = registry.get('core.admin')
  assert.equal(adminExt.rail.visible(runtime.createCtxFor('core.admin')), false)

  store.set('user', { id: 'u1', isAdmin: true })
  assert.equal(adminExt.rail.visible(runtime.createCtxFor('core.admin')), true)

  const operatorExt = registry.get('dev.atoll.recipes.operator-console')
  assert.equal(operatorExt.rail.visible(runtime.createCtxFor(operatorExt.id)), false)
  const operatorCtx = runtime.createCtxFor(operatorExt.id)
  operatorCtx.state.operatorBots = [{ bot_id: 'bot_1' }]
  assert.equal(operatorExt.rail.visible(runtime.createCtxFor(operatorExt.id)), true)
})

test('first-party extensions wire slots, publicEvents, listeners, and /roll command end to end', async () => {
  const registry = new ExtensionRegistry()
  for (const ext of extensions) registry.add(ext)

  const store = storeActionsPlugin.client.context(testContext({ store: createFrameworkStore({ user: null }) }))(testContext({}))
  const cmd = commandPlugin.client.context(testContext({}))(testContext({}))

  const runtime = new ExtensionRuntime({
    registry,
    mode: 'testing',
    services: resolveHostServices(testContext({
      storeActions: store
    }))
  })
  runtime.registerCommands(cmd)

  // The calls pip lives in the global slot and hides itself until a call is
  // active; chat.roomBanner keeps the hangouts strip.
  assert.deepEqual(
    runtime.getSlotFillers('chat.global').map((f) => f.component),
    ['calls-pip-banner', 'p2p-offers']
  )
  assert.deepEqual(
    runtime.getSlotFillers('chat.roomBanner').map((f) => f.component),
    ['hangouts-strip-banner']
  )

  // chat:room-selected propagates to media/links listeners
  await runtime.emit('core.chat', 'chat:room-selected', { roomId: 'room-7' })
  assert.equal(runtime.createCtxFor('core.media').state.activeRoomId, 'room-7')
  assert.equal(runtime.createCtxFor('core.links').state.activeRoomId, 'room-7')

  // chat:composer-insert publicEvent updates store
  await runtime.emit('core.links', 'chat:composer-insert', { text: 'https://atoll.chat' })
  assert.equal(store.get('composerInsert').text, 'https://atoll.chat')

  // /roll command executes and routes local_message via chat:post-local-message
  const rollRes = await cmd.execute('roll', ['2'], {
    roomId: 'room-7',
    emitLocalMessage: (payload) => runtime.emit('core.chat', 'chat:post-local-message', payload)
  })
  assert.equal(rollRes.type, 'local_message')
  assert.match(rollRes.content, /^Rolled 2 dice:/)
  assert.equal(store.get('localMessages').length, 1)
  assert.equal(store.get('localMessages')[0].roomId, 'room-7')
})

test('buildVocabulary includes all bundled extensions routes, overlays, slots, commands, and sessions', () => {
  const registry = new ExtensionRegistry()
  for (const ext of extensions) registry.add(ext)
  const vocab = buildVocabulary(registry)

  assert.equal(vocab.routes.details.length, 11)
  assert.ok(vocab.routes.overlays.some((o) => o.route === 'room-settings' && o.extensionId === 'core.chat'))
  assert.ok(vocab.routes.overlays.some((o) => o.route === 'bots-room-grants' && o.extensionId === 'core.bots'))
  assert.ok(vocab.routes.overlays.some((o) => o.route === 'bot-ui-preview' && o.extensionId === 'core.bots'))
  assert.ok(vocab.routes.overlays.some((o) => o.route === 'capsule-surfaces' && o.extensionId === 'core.bots'))
  assert.ok(vocab.routes.overlays.some((o) => o.route === 'call-pre' && o.extensionId === 'core.calls'))
  assert.ok(vocab.commands.some((c) => c.name === 'roll' && c.extensionId === 'core.chat'))
  assert.ok(vocab.sessions.some((s) => s.type === 'voice' && s.extensionId === 'core.hangouts'))
})
