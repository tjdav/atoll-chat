import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

test('Capacitor wrapper targets the Coralite build output', () => {
  const config = read('../capacitor.config.json')
  assert.equal(config.webDir, 'dist')
  assert.equal(config.appName, 'Atoll Chat')
  assert.match(config.appId, /^[a-z]+(\.[a-z]+)+$/)
})

test('Tauri wrapper targets the Coralite build output', () => {
  const config = read('../src-tauri/tauri.conf.json')
  assert.equal(config.build.frontendDist, '../dist')
  assert.equal(config.app.windows.length, 1)
  assert.ok(config.app.windows[0].minWidth <= 390)
})
