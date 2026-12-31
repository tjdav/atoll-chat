import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  mountCapsule,
  validateCapsuleSource
} from '../src/lib/bot/capsule-host.js'
import { scopeCapsuleCss } from '../src/lib/bot/capsule-ui.js'
import {
  collectCapsuleUiTags,
  loadCapsulePrimitiveComponents
} from '../src/lib/bot/capsule-primitives.js'

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/capsule-ui-validation.json', import.meta.url), 'utf8'))

const MAGIC_SOURCE = fixtures.cases[0].source
const MAGIC_TAG = 'x-magic-8-ball'
const MANIFEST = {
  capsuleId: 'cap_1',
  version: '1.0.0',
  actions: [
    { name: 'shake', description: 'Ask', argsSchema: { type: 'object', properties: {} } },
    { name: 'ask', description: 'Ask question', argsSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' } } } }
  ]
}

class FakeTextNode {
  constructor (text = '') {
    this.nodeType = 3
    this.textContent = text
    this.parentNode = null
  }
}

class FakeElement {
  constructor (tag, document) {
    this.nodeType = 1
    this.localName = tag.toLowerCase()
    this.tagName = tag.toUpperCase()
    this.document = document
    this.attributes = new Map()
    this.children = []
    this.parentNode = null
    this.listeners = new Map()
    this._textContent = ''
    this.value = ''
    this.checked = false
    this.disabled = false
  }

  get parentElement () { return this.parentNode }
  get textContent () {
    if (this.children.length === 0) return this._textContent
    return this.children.map((child) => child.textContent).join('')
  }

  set textContent (value) {
    this.children = []
    this._textContent = String(value ?? '')
  }

  setAttribute (name, value) {
    const key = String(name).toLowerCase()
    this.attributes.set(key, String(value))
  }

  getAttribute (name) {
    const key = String(name).toLowerCase()
    return this.attributes.has(key) ? this.attributes.get(key) : null
  }

  hasAttribute (name) {
    return this.attributes.has(String(name).toLowerCase())
  }

  removeAttribute (name) {
    this.attributes.delete(String(name).toLowerCase())
  }

  appendChild (node) {
    if (node.parentNode) node.remove()
    node.parentNode = this
    this.children.push(node)
    return node
  }

  replaceChildren (...nodes) {
    for (const child of this.children) child.parentNode = null
    this.children = []
    for (const node of nodes) this.appendChild(node)
  }

  remove () {
    if (!this.parentNode) return
    const index = this.parentNode.children.indexOf(this)
    if (index >= 0) this.parentNode.children.splice(index, 1)
    this.parentNode = null
  }

  addEventListener (type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(callback)
  }

  removeEventListener (type, callback) {
    this.listeners.get(type)?.delete(callback)
  }

  dispatchEvent (event) {
    let node = this
    let stopped = false
    const wrapped = {
      ...event,
      stopPropagation: () => { stopped = true }
    }
    while (node && !stopped) {
      const listeners = [...(node.listeners?.get?.(event.type) ?? [])]
      for (const listener of listeners) listener(wrapped)
      if (event.bubbles === false) break
      node = node.parentNode
    }
    return true
  }

  querySelectorAll (selector) {
    const out = []
    const match = (node) => {
      if (selector === '[name]') return node.nodeType === 1 && node.hasAttribute('name')
      return false
    }
    const walk = (node) => {
      for (const child of node.children ?? []) {
        if (match(child)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
}

function fakeDocument () {
  const head = new FakeElement('head', null)
  const doc = {
    head,
    documentElement: head,
    createElement (tag) {
      const el = new FakeElement(tag, doc)
      return el
    },
    createTextNode (text) {
      return new FakeTextNode(text)
    }
  }
  return doc
}

function event (type, target, host, detail = {}) {
  const path = []
  let node = target
  while (node) {
    path.push(node)
    if (node === host) break
    node = node.parentNode
  }
  return {
    type,
    target,
    detail,
    bubbles: true,
    composedPath: () => path
  }
}

test('client validation agrees with shared engine fixtures', () => {
  for (const fixture of fixtures.cases) {
    const result = validateCapsuleSource(fixture.source, fixture.tag)
    assert.equal(result.valid, fixture.valid, `${fixture.name}: ${JSON.stringify(result.errors)}`)
    for (const code of fixture.expectedCodes ?? []) {
      assert.ok(result.errors.some((entry) => entry.code === code), `${fixture.name} should report ${code}`)
    }
  }
})

test('validation enforces tag, template, attributes, tags, script and getters', () => {
  assert.equal(validateCapsuleSource('<template><p>Hi</p></template>', 'bad').errors.some((e) => e.code === 'invalid_capsule_tag'), true)
  assert.equal(validateCapsuleSource('<template id="x-other"><p>Hi</p></template>', 'x-test').errors.some((e) => e.code === 'template_tag_mismatch'), true)
  assert.equal(validateCapsuleSource('<template id="x-test"><p>Hi</p></template>', 'x-test').valid, true)
  assert.equal(validateCapsuleSource('<template><button>Hi</button></template>', 'x-test').errors.some((e) => e.code === 'unsupported_tag'), true)
  assert.equal(validateCapsuleSource('<template><p style="color:red">Hi</p></template>', 'x-test').errors.some((e) => e.code === 'banned_attribute'), true)
  assert.equal(validateCapsuleSource('<template><ui-button bogus="1">Hi</ui-button></template>', 'x-test').errors.some((e) => e.code === 'unsupported_attribute'), true)
  assert.equal(validateCapsuleSource('<template><ui-button label="Ask" action="shake">Ask</ui-button></template>', 'x-test').valid, true)
  assert.equal(validateCapsuleSource('<template><p>Hi</p></template><script type="module">export function client({}) {}</script>', 'x-test').errors.some((e) => e.code === 'unsupported_script'), true)
  assert.equal(validateCapsuleSource('<template><p>{{ x }}</p></template><script type="module">export const getters = { x: ({ state }) => state.value ?? 0 }</script>', 'x-test').valid, true)
  const invalidGetter = validateCapsuleSource('<template><p>{{ x }}</p></template><script type="module">export const getters = { x: ({ state }) => state.foo() }</script>', 'x-test')
  assert.equal(invalidGetter.valid, false)
  assert.ok(invalidGetter.errors.some((e) => e.code === 'unsupported_script'))
})

test('scoped CSS mirrors Coralite light-DOM scoping and rejects unsafe CSS', () => {
  const scoped = scopeCapsuleCss(':host { display: block; } .card { color: red; }', 'x-demo[data-capsule-instance="s1"]')
  assert.deepEqual(scoped.errors, [])
  assert.match(scoped.css, /@layer components/)
  assert.match(scoped.css, /@supports \(@scope\)/)
  assert.match(scoped.css, /@scope \(x-demo\[data-capsule-instance="s1"\]\)/)
  assert.match(scoped.css, /@supports not \(@scope\)/)
  assert.match(scoped.css, /:where\(x-demo\[data-capsule-instance="s1"\]\) \.card/)

  for (const raw of [
    '@import url(https://evil.example/x.css);',
    'body { color: red; }',
    ':root { --x: 1; }',
    '.x { position: fixed; inset: 0; }',
    'slot { color: red; }'
  ]) {
    const result = scopeCapsuleCss(raw, 'x-demo[data-capsule-instance="s1"]')
    assert.ok(result.errors.length > 0, `should reject ${raw}`)
  }
})

test('mounts, updates getters/tokens, handles local input state and actions, and destroys cleanly', () => {
  const doc = fakeDocument()
  const container = doc.createElement('div')
  const actions = []
  const errors = []
  const handle = mountCapsule({
    container,
    tag: MAGIC_TAG,
    source: MAGIC_SOURCE,
    state: {},
    manifest: MANIFEST,
    onAction: (payload) => actions.push(payload),
    onError: (failure) => errors.push(failure),
    document: doc
  })
  assert.equal(handle.mounted, true)
  assert.equal(container.children.length, 1)
  const host = container.children[0]
  assert.equal(host.localName, MAGIC_TAG)
  assert.match(host.textContent, /Ask the Magic 8-Ball/)
  assert.match(host.textContent, /Ask/)
  const findElement = (root, tag) => {
    if (root.nodeType === 1 && root.localName === tag) return root
    for (const child of root.children ?? []) {
      const found = findElement(child, tag)
      if (found) return found
    }
    return null
  }
  const button = findElement(host, 'ui-button')
  assert.equal(button.getAttribute('label'), 'Ask')

  handle.update({ result: 'It is certain.' })
  assert.match(host.textContent, /It is certain\./)

  button.dispatchEvent(event('click', button, host, {}))
  assert.equal(actions.length, 1)
  assert.equal(actions[0].action, 'shake')
  assert.equal(actions[0].capsuleId, 'cap_1')
  assert.equal(errors.length, 0)

  const styleEl = doc.head.children.find((node) => node.getAttribute('data-capsule-style') === handle.scopeId)
  assert.ok(styleEl)
  handle.destroy()
  assert.equal(container.children.length, 0)
  assert.equal(doc.head.children.includes(styleEl), false)
})

test('local named controls update tokens and merge action args with validation', () => {
  const doc = fakeDocument()
  const container = doc.createElement('div')
  const source = '<template><ui-input name="question" value="{{ question }}"></ui-input><ui-button action="ask">Ask</ui-button><ui-text>{{ question }}</ui-text></template>'
  const actions = []
  const errors = []
  const handle = mountCapsule({
    container,
    tag: 'x-form-demo',
    source,
    manifest: MANIFEST,
    onAction: (payload) => actions.push(payload),
    onError: (failure) => errors.push(failure),
    document: doc
  })
  assert.equal(handle.mounted, true)
  const host = container.children[0]
  const input = host.children[0]
  const button = host.children[1]
  const text = host.children[2]
  input.dispatchEvent(event('ui-input', input, host, { value: 'Will it work?' }))
  assert.equal(host.textContent.includes('Will it work?'), true)
  assert.equal(text.textContent, 'Will it work?')
  assert.equal(input.getAttribute('value'), 'Will it work?')

  // Missing required question is rejected at action dispatch time.
  button.dispatchEvent(event('click', button, host, {}))
  assert.equal(actions.length, 1)
  assert.equal(actions[0].args.question, 'Will it work?')

  const invalidSource = '<template><ui-button action="ask">Ask</ui-button></template>'
  const invalid = mountCapsule({
    container: doc.createElement('div'),
    tag: 'x-invalid-action',
    source: invalidSource,
    manifest: { ...MANIFEST, actions: [{ name: 'ask', argsSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' } } } }] },
    onAction: (payload) => actions.push(payload),
    onError: (failure) => errors.push(failure),
    document: doc
  })
  assert.equal(invalid.mounted, true)
  const invalidHost = invalid.root
  const invalidButton = invalidHost.children[0]
  invalidButton.dispatchEvent(event('click', invalidButton, invalidHost, {}))
  assert.equal(actions.length, 1)
  assert.ok(errors.some((e) => e.stage === 'action'))
  handle.destroy()
  invalid.destroy()
})

test('invalid source never mounts and multiple instances scope independently', () => {
  const doc = fakeDocument()
  const container = doc.createElement('div')
  const failed = mountCapsule({ container, tag: 'x-bad', source: '<div>no template</div>', document: doc })
  assert.equal(failed.mounted, false)
  assert.equal(container.children.length, 0)

  const one = mountCapsule({ container, tag: MAGIC_TAG, source: MAGIC_SOURCE, document: doc })
  const two = mountCapsule({ container, tag: MAGIC_TAG, source: MAGIC_SOURCE, document: doc })
  assert.equal(one.mounted, true)
  assert.equal(two.mounted, true)
  assert.notEqual(one.scopeId, two.scopeId)
  const styles = doc.head.children.filter((node) => node.getAttribute?.('data-capsule-style'))
  assert.equal(styles.length, 2)
  assert.notEqual(styles[0].textContent, styles[1].textContent)
  one.destroy()
  two.destroy()
  assert.equal(container.children.length, 0)
})

test('capsule plugin owns validation/mount and caches immutable manifests by version', async () => {
  const { default: capsulePlugin } = await import('../src/plugins/capsule-plugin.js')
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return {
      ok: true,
      status: 200,
      json: async () => ({ capsuleId: 'cap_1', version: '1.0.0', ui: { componentTag: MAGIC_TAG, source: MAGIC_SOURCE } })
    }
  }
  try {
    const factory = await capsulePlugin.client.context(testContext({}))
    const toasts = []
    const capsule = factory(testContext({
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      storeActions: { set: (key, value) => toasts.push([key, value]) }
    }))
    assert.equal(await capsule.enabled(), true)
    assert.equal(typeof capsule.validateSource, 'function')
    assert.equal(typeof capsule.surfaceLayout.clampPosition, 'function')
    assert.equal(typeof capsule.surfaceLayout.normalizePosition, 'function')
    assert.equal(typeof capsule.surfaceLayout.nextFocusTarget, 'function')
    assert.deepEqual(capsule.surfaceLayout.dialogKinds, ['modal', 'sheet', 'floating', 'popover'])
    assert.equal(capsule.validateSource(MAGIC_SOURCE, MAGIC_TAG).valid, true)
    const first = await capsule.fetchManifest('cap_1', '1.0.0')
    const second = await capsule.fetchManifest('cap_1', '1.0.0')
    assert.equal(first, second)
    assert.deepEqual(calls, ['/api/v1/capsules/cap_1/versions/1.0.0/manifest'])
    const failed = capsule.mount({ container: {}, tag: 'x-bad', source: '<div>bad</div>' })
    assert.equal(failed.mounted, false)
    assert.equal(failed.error, 'missing_document')
    assert.equal(toasts[0][1].kind, 'error')

    const pluginDoc = fakeDocument()
    const pluginContainer = pluginDoc.createElement('div')
    const mounted = capsule.mount({
      container: pluginContainer,
      tag: MAGIC_TAG,
      source: MAGIC_SOURCE,
      manifest: MANIFEST,
      document: pluginDoc
    })
    assert.equal(mounted.mounted, true)
    assert.equal(pluginContainer.children.length, 1)
    mounted.destroy()
    assert.equal(pluginContainer.children.length, 0)

    const disabled = factory(testContext({ capabilities: { get: async () => ({ bots_enabled: false, capsules_enabled: true }) } }))
    assert.equal(await disabled.enabled(), false)
    await assert.rejects(() => disabled.fetchManifest('cap_1', '1.0.0'), (err) => err.code === 'capsules_disabled')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('mountCapsule resolves atoll asset references and revokes blob URLs on destroy', async () => {
  const doc = fakeDocument()
  const container = doc.createElement('div')
  const source = '<template><ui-image src="atoll://slot/cover" alt="Cover"></ui-image><ui-image src="{{ image }}" alt="Dynamic"></ui-image></template>'
  const resolved = []
  const created = []
  const revoked = []
  const errors = []
  const handle = mountCapsule({
    container,
    tag: 'x-asset-demo',
    source,
    state: { image: 'atoll://asset/asset_2' },
    assetResolver: async (ref) => {
      resolved.push(ref)
      return { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' }
    },
    createObjectUrl: () => {
      const url = `blob:test-${created.length + 1}`
      created.push(url)
      return url
    },
    revokeObjectUrl: (url) => revoked.push(url),
    onError: (failure) => errors.push(failure),
    document: doc
  })
  assert.equal(handle.mounted, true)
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  await flush()
  const findImages = (node, out = []) => {
    if (node.localName === 'ui-image') out.push(node)
    for (const child of node.children ?? []) findImages(child, out)
    return out
  }
  const images = findImages(container.children[0])
  assert.equal(images.length, 2)
  assert.deepEqual(resolved, ['atoll://slot/cover', 'atoll://asset/asset_2'])
  assert.equal(images[0].getAttribute('src'), 'blob:test-1')
  assert.equal(images[0].getAttribute('data-atoll-asset'), 'atoll://slot/cover')
  assert.equal(images[1].getAttribute('src'), 'blob:test-2')
  assert.equal(images[1].getAttribute('data-atoll-asset'), 'atoll://asset/asset_2')

  handle.update({ image: 'atoll://asset/asset_3' })
  await flush()
  assert.equal(images[1].getAttribute('src'), 'blob:test-3')
  assert.equal(images[1].getAttribute('data-atoll-asset'), 'atoll://asset/asset_3')
  assert.equal(errors.length, 0)

  handle.destroy()
  assert.deepEqual(new Set(revoked), new Set(created))
})

test('mountCapsule reports asset resolution failures without breaking other bindings', async () => {
  const doc = fakeDocument()
  const container = doc.createElement('div')
  const errors = []
  const handle = mountCapsule({
    container,
    tag: 'x-asset-error',
    source: '<template><ui-image src="atoll://asset/missing" alt="Missing"></ui-image><p>{{ label }}</p></template>',
    state: { label: 'still rendered' },
    assetResolver: async () => { throw new Error('asset_not_found') },
    onError: (failure) => errors.push(failure),
    document: doc
  })
  assert.equal(handle.mounted, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(handle.root.textContent.includes('still rendered'), true)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].stage, 'asset')
  assert.equal(errors[0].code, 'asset_resolve_failed')
  assert.equal(errors[0].error, 'asset_not_found')
  handle.destroy()
})

test('loads generated UI primitive components before mounting', async () => {
  const validation = validateCapsuleSource(MAGIC_SOURCE, MAGIC_TAG, { manifest: MANIFEST })
  assert.equal(validation.valid, true)
  assert.deepEqual(
    collectCapsuleUiTags(validation.ast).filter((tag) => tag.startsWith('ui-')).sort(),
    ['ui-button', 'ui-text']
  )
  const loaded = []
  const previous = globalThis.__coralite__
  globalThis.__coralite__ = {
    dom: {
      loadComponent: async (tag) => { loaded.push(tag) }
    }
  }
  try {
    const tags = await loadCapsulePrimitiveComponents(validation.ast)
    assert.deepEqual([...tags].sort(), ['ui-button', 'ui-text'])
    assert.deepEqual([...loaded].sort(), ['ui-button', 'ui-text'])
  } finally {
    if (previous === undefined) delete globalThis.__coralite__
    else globalThis.__coralite__ = previous
  }
})
