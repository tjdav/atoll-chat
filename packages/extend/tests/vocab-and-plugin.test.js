import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildVocabulary, defineExtension, ExtensionRegistry, runVocabCli } from '../src/index.js'
import extensionPlugin from '../src/plugin.js'

test('buildVocabulary aggregates routes (including overlays), commands, settings, triggers, domains, and slots', () => {
  const chat = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'Chat',
    permissions: ['storage'],
    detail: { route: 'chat', component: 'chat-view', title: 'Chat', slots: { toolbar: { multiple: true } } },
    overlays: [{ route: 'room-settings', component: 'room-settings', title: 'Room Settings' }],
    emits: [{ event: 'chat:room-selected', schema: { roomId: 'string' } }],
    commands: [{ name: 'roll', description: 'Roll dice', handler: () => ({ type: 'none' }) }]
  })

  const rss = defineExtension({
    id: 'vendor.rss',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'RSS',
    permissions: ['network'],
    domains: ['feeds.example.com'],
    detail: { route: 'rss', component: 'x-rss-view', title: 'RSS' },
    slots: [{ slot: 'chat.toolbar', component: 'x-rss-btn', order: 1 }],
    settings: [{ key: 'feedUrl', type: 'text', label: 'Feed URL' }],
    triggers: [{ id: 't1', event: 'chat:room-selected', handler: () => {} }]
  })

  const registry = new ExtensionRegistry()
  registry.add(chat)
  registry.add(rss)

  const vocab = buildVocabulary(registry)
  assert.equal(vocab.routes.overlays.length, 1)
  assert.equal(vocab.routes.overlays[0].route, 'room-settings')
  assert.equal(vocab.commands.length, 2)
  assert.equal(vocab.settings.length, 1)
  assert.equal(vocab.triggers.length, 1)
  assert.deepEqual(vocab.domains, ['feeds.example.com'])
  assert.equal(vocab.slots['core.chat'].toolbar.fillers[0].component, 'x-rss-btn')
})

test('runVocabCli outputs valid JSON and filters by section', async () => {
  const out = await runVocabCli(['vocab', '--json', '--section=reserved'])
  const parsed = JSON.parse(out)
  assert.ok(parsed.reserved)
  assert.ok(parsed.reserved.coreCommands.includes('help'))
  assert.ok(parsed.reserved.preferencePrefixes.includes('app:'))
})

test('extensionPlugin returns configured Coralite plugin with server & client runtime contexts', async () => {
  const chat = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    label: 'Chat',
    detail: { route: 'chat', component: 'chat-view', title: 'Chat' },
    commands: [{ name: 'roll', description: 'Roll', handler: () => ({ type: 'local_message', content: '4' }) }]
  })

  const plugin = extensionPlugin({ extensions: [chat], mode: 'testing' })
  assert.equal(plugin.name, 'extensions')

  const serverApi = plugin.server.context({})({})
  assert.equal(serverApi.size(), 1)
  assert.equal(serverApi.ownerOfRoute('chat')?.id, 'core.chat')

  globalThis.__ATOLL_EXTENSIONS__ = [chat]
  try {
    const clientFactory = await plugin.client.context({ config: { bootstrapModule: '', mode: 'testing' } })
    const registeredCommands = []
    const clientApi = clientFactory({
      command: { register: (cmd) => registeredCommands.push(cmd) }
    })
    assert.equal(clientApi.size(), 1)
    assert.equal(registeredCommands.length, 1)
    assert.equal(registeredCommands[0].name, 'roll')
    assert.equal(typeof clientApi.bindComponent, 'function')
  } finally {
    delete globalThis.__ATOLL_EXTENSIONS__
  }
})
