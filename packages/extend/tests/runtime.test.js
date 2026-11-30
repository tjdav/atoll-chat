import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defineExtension, ExtensionRegistry, ExtensionRuntime } from '../src/index.js'

test('ExtensionRuntime runs lifecycle hooks, aborts signals on deactivate, and isolates errors', async () => {
  const events = []
  const errors = []

  const extA = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'chat', component: 'chat-view', title: 'Chat' },
    onRegister: (ctx) => events.push(`register:${ctx.id}`),
    onActivate: (ctx) => {
      events.push(`activate:${ctx.id}`)
      ctx.signal.addEventListener('abort', () => events.push(`abort:${ctx.id}`))
    },
    onDeactivate: (ctx) => events.push(`deactivate:${ctx.id}`)
  })

  const extBad = defineExtension({
    id: 'vendor.broken',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'broken', component: 'x-broken-view', title: 'Broken' },
    onRegister: () => { throw new Error('boom') }
  })

  const registry = new ExtensionRegistry()
  registry.add(extA)
  registry.add(extBad)

  const runtime = new ExtensionRuntime({
    registry,
    onError: (err, meta) => errors.push({ msg: err.message, phase: meta.phase, id: meta.extensionId })
  })

  await runtime.registerAll()
  assert.deepEqual(events, ['register:core.chat'])
  assert.equal(errors.length, 1)
  assert.equal(errors[0].id, 'vendor.broken')

  await runtime.activate('core.chat', { surface: 'detail', scope: { roomId: 'r1' } })
  assert.equal(runtime.isActive('core.chat'), true)
  await runtime.deactivate('core.chat')
  assert.equal(runtime.isActive('core.chat'), false)
  assert.deepEqual(events, ['register:core.chat', 'activate:core.chat', 'abort:core.chat', 'deactivate:core.chat'])
})

test('ExtensionRuntime directional event bus supports emits, publicEvents, filtered triggers, Promise.allSettled, and runtime schema check', async () => {
  const received = []
  const inserted = []

  const chat = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'chat', component: 'chat-view', title: 'Chat' },
    emits: [{ event: 'chat:room-selected', schema: { roomId: 'string' } }],
    publicEvents: [{
      event: 'chat:composer-insert',
      schema: { text: 'string' },
      handler: (detail, ctx) => inserted.push(`${ctx.id}:${detail.text}`)
    }]
  })

  const plugin = defineExtension({
    id: 'vendor.snippets',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'snippets', component: 'x-snippets-view', title: 'Snippets' },
    listens: [
      { event: 'chat:room-selected', handler: (d) => received.push(`listen:${d.roomId}`) },
      { event: 'chat:room-selected', handler: () => { throw new Error('listener fail') } }
    ],
    triggers: [
      {
        id: 'vipRoom',
        event: 'chat:room-selected',
        filter: (d) => d.roomId === 'vip',
        handler: (d) => received.push(`trigger:${d.roomId}`)
      }
    ]
  })

  const registry = new ExtensionRegistry()
  registry.add(chat)
  registry.add(plugin)

  const runtime = new ExtensionRuntime({ registry, mode: 'testing', onError: () => {} })

  // Owner emits broadcast
  const res1 = await runtime.emit('core.chat', 'chat:room-selected', { roomId: 'vip' })
  assert.equal(res1.delivered, 2)
  assert.equal(res1.errors.length, 1)
  assert.deepEqual(received, ['listen:vip', 'trigger:vip'])

  // Third-party CANNOT emit core.chat's private emits
  await assert.rejects(() => runtime.emit('vendor.snippets', 'chat:room-selected', { roomId: 'r2' }), /not authorized/)

  // Third-party CAN emit core.chat's publicEvents
  await runtime.emit('vendor.snippets', 'chat:composer-insert', { text: 'hello' })
  assert.deepEqual(inserted, ['core.chat:hello'])

  // Schema violation throws in testing mode
  await assert.rejects(() => runtime.emit('vendor.snippets', 'chat:composer-insert', { text: 123 }), /expected string/)

  // Schema violation warns and drops in production mode
  const prodRuntime = new ExtensionRuntime({ registry, mode: 'production' })
  const dropped = await prodRuntime.emit('vendor.snippets', 'chat:composer-insert', { text: 123 })
  assert.equal(dropped.dropped, true)
  assert.equal(dropped.delivered, 0)
})

test('ExtensionRuntime registerMount / bindComponent blocks privilege escalation and supports onScopeChange', () => {
  const chat = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'chat', component: 'chat-view', title: 'Chat', slots: { toolbar: { multiple: true } } }
  })
  const third = defineExtension({
    id: 'vendor.snippets',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'snippets', component: 'x-snippets-view', title: 'Snippets' },
    slots: [{ slot: 'chat.toolbar', component: 'x-snippets-btn', order: 1 }]
  })

  const registry = new ExtensionRegistry()
  registry.add(chat)
  registry.add(third)

  const runtime = new ExtensionRuntime({
    registry,
    services: { corePlugins: { auth: { token: 'top-secret' } } }
  })

  const thirdEl = { tagName: 'X-SNIPPETS-BTN', dataset: {} }
  // Cannot register third-party tag under core.chat
  assert.throws(() => runtime.registerMount(thirdEl, { extensionId: 'core.chat' }), /Privilege violation/)

  // Valid mount under vendor.snippets
  runtime.registerMount(thirdEl, { extensionId: 'vendor.snippets', surface: 'slot', slot: 'chat.toolbar', scope: { roomId: 'r1' } })

  const ac = new AbortController()
  const ctx = runtime.bindComponent({ root: thirdEl, signal: ac.signal })
  assert.equal(ctx.id, 'vendor.snippets')
  assert.equal(ctx.scope.roomId, 'r1')
  assert.equal(ctx.auth, undefined)

  const scopes = []
  ctx.onScopeChange((s) => scopes.push(s.roomId))
  runtime.updateScope(thirdEl, { roomId: 'r2' })
  ac.abort()
  runtime.updateScope(thirdEl, { roomId: 'r3' })
  assert.deepEqual(scopes, ['r2'])

  // Unmounted element cannot call bindComponent
  assert.throws(() => runtime.bindComponent({ root: { tagName: 'CHAT-VIEW' } }), /not mounted by a trusted host/)
})

test('ExtensionRuntime getSlotFillers sorts by order and filters via visible(ctx)', () => {
  const chat = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'chat', component: 'chat-view', title: 'Chat', slots: { toolbar: { multiple: true } } }
  })
  const ext1 = defineExtension({
    id: 'vendor.beta',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'beta', component: 'x-beta-view', title: 'Beta' },
    slots: [{ slot: 'chat.toolbar', component: 'x-beta-btn', order: 20 }]
  })
  const ext2 = defineExtension({
    id: 'vendor.alpha',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'alpha', component: 'x-alpha-view', title: 'Alpha' },
    slots: [{ slot: 'chat.toolbar', component: 'x-alpha-btn', order: 10, visible: (ctx) => ctx.scope?.allowAlpha === true }]
  })

  const registry = new ExtensionRegistry()
  registry.add(chat)
  registry.add(ext1)
  registry.add(ext2)
  const runtime = new ExtensionRuntime({ registry })

  assert.deepEqual(
    runtime.getSlotFillers('chat.toolbar', { scope: { allowAlpha: false } }).map((f) => f.component),
    ['x-beta-btn']
  )
  assert.deepEqual(
    runtime.getSlotFillers('chat.toolbar', { scope: { allowAlpha: true } }).map((f) => f.component),
    ['x-alpha-btn', 'x-beta-btn']
  )
})

test('ExtensionRuntime registers declared commands and derived /<slug> settings commands', async () => {
  const prefs = new Map()
  const secrets = new Map()

  const ext = defineExtension({
    id: 'vendor.rss',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'RSS',
    detail: { route: 'rss', component: 'x-rss-view', title: 'RSS' },
    commands: [
      { name: 'ping-rss', description: 'Ping', handler: (ctx) => ({ type: 'local_message', content: `pong:${ctx.id}` }) }
    ],
    settings: [
      { key: 'refreshSec', type: 'number', label: 'Refresh', default: 60 },
      { key: 'apiKey', type: 'secret', label: 'API Key' }
    ]
  })

  const registry = new ExtensionRegistry()
  registry.add(ext)

  const runtime = new ExtensionRuntime({
    registry,
    services: {
      preferences: {
        get: (k) => prefs.get(k) ?? null,
        set: (k, v) => prefs.set(k, v),
        delete: (k) => prefs.delete(k),
        subscribe: () => () => {}
      },
      secureStorage: {
        get: (k) => secrets.get(k) ?? null,
        set: (k, v) => secrets.set(k, v),
        delete: (k) => secrets.delete(k)
      }
    }
  })

  const registered = new Map()
  runtime.registerCommands({ register: (cmd) => registered.set(cmd.name, cmd) })

  assert.ok(registered.has('ping-rss'))
  assert.ok(registered.has('rss'))

  const pingRes = await registered.get('ping-rss').handler([])
  assert.equal(pingRes.content, 'pong:vendor.rss')

  await registered.get('rss').handler(['set', 'refreshSec', '300'])
  assert.equal(prefs.get('ext:vendor.rss:refreshSec'), 300)

  await registered.get('rss').handler(['set', 'apiKey', 'topsecret'])
  assert.equal(secrets.get('ext:vendor.rss:apiKey'), 'topsecret')

  const secretRead = await registered.get('rss').handler(['get', 'apiKey'])
  assert.equal(secretRead.content, 'apiKey: Set')

  const card = await registered.get('rss').handler([])
  assert.match(card.content, /refreshSec: 300/)
  assert.match(card.content, /apiKey: Set/)
  assert.doesNotMatch(card.content, /topsecret/)

  await registered.get('rss').handler(['reset'])
  assert.equal(prefs.size, 0)
  assert.equal(secrets.size, 0)
})

test('ExtensionRuntime provides sandboxed schema-validated ctx.sessions facade', async () => {
  const sentSignals = []
  const createdSessions = []

  const whiteboard = defineExtension({
    id: 'vendor.board',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'board', component: 'x-board-view', title: 'Board' },
    sessions: [{
      type: 'whiteboard',
      maxParticipants: 8,
      maxPerRoom: 1,
      heartbeatInterval: 30,
      metadata: { title: 'string' },
      signaling: { stroke: { x: 'number', y: 'number' } }
    }]
  })

  const registry = new ExtensionRegistry()
  registry.add(whiteboard)

  const runtime = new ExtensionRuntime({
    registry,
    services: {
      sessionTransport: {
        list: async () => [{ id: 's1', type: 'whiteboard' }, { id: 's2', type: 'other' }],
        create: async (roomId, opts) => { createdSessions.push({ roomId, opts }); return { id: 's1', ...opts } },
        join: async () => ({ joined: true }),
        leave: async () => {},
        heartbeat: async () => {},
        sendSignal: async (roomId, sid, msg) => sentSignals.push({ roomId, sid, msg }),
        onSignal: () => () => {},
        onRosterChange: () => () => {}
      }
    }
  })

  const ctx = runtime.createCtxFor('vendor.board')
  assert.ok(ctx.sessions)
  assert.equal(ctx.session, undefined)

  const list = await ctx.sessions.list('room-1')
  assert.equal(list.length, 1)
  assert.equal(list[0].type, 'whiteboard')

  await ctx.sessions.create('room-1', 'whiteboard', { title: 'Sprint' })
  assert.equal(createdSessions[0].opts.maxParticipants, 8)
  await assert.rejects(() => ctx.sessions.create('room-1', 'whiteboard', { title: 42 }), /expected string/)

  await ctx.sessions.sendSignal('room-1', 's1', 'whiteboard', 'stroke', { x: 10, y: 20 })
  assert.equal(sentSignals.length, 1)
  await assert.rejects(() => ctx.sessions.sendSignal('room-1', 's1', 'whiteboard', 'stroke', { x: 'bad', y: 20 }), /expected number/)

  await runtime.dispose()
})
