import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openExternal } from '../src/lib/platform/open-external.js'

test('tauri hands the link to the opener plugin', async () => {
  const calls = []
  const windowRef = {
    __TAURI__: { core: { invoke: async (command, args) => calls.push([command, args]) } }
  }
  assert.equal(await openExternal('https://example.com/a?b=1', { windowRef }), true)
  assert.deepEqual(calls, [['plugin:opener|open_url', { url: 'https://example.com/a?b=1' }]])
})

test('capacitor uses the App plugin', async () => {
  const opened = []
  const windowRef = { Capacitor: { Plugins: { App: { openUrl: async (opts) => opened.push(opts) } } } }
  assert.equal(await openExternal('http://example.com', { windowRef }), true)
  assert.deepEqual(opened, [{ url: 'http://example.com/' }])
})

test('the web falls back to window.open with noopener', async () => {
  const opened = []
  const windowRef = { open: (...args) => opened.push(args) }
  assert.equal(await openExternal('https://example.com', { windowRef }), true)
  assert.deepEqual(opened, [['https://example.com/', '_blank', 'noopener,noreferrer']])
})

test('unsafe or malformed URLs are never opened', async () => {
  const opened = []
  const windowRef = { open: (...args) => opened.push(args) }
  assert.equal(await openExternal('javascript:alert(1)', { windowRef }), false)
  assert.equal(await openExternal('not a url', { windowRef }), false)
  assert.equal(await openExternal('', { windowRef }), false)
  assert.deepEqual(opened, [])
})

test('a failing native bridge falls through to the web', async () => {
  const opened = []
  const windowRef = {
    __TAURI__: { core: { invoke: async () => { throw new Error('denied') } } },
    open: (...args) => opened.push(args)
  }
  assert.equal(await openExternal('https://example.com', { windowRef }), true)
  assert.equal(opened.length, 1)
})
