import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  applyRootTheme,
  applyThemeColor,
  normalizeThemeMode,
  prefersDarkScheme,
  readNativeDarkMode,
  readNativeScheme,
  resolveColorScheme,
  THEME_BACKGROUND_COLORS,
  watchSystemColorScheme
} from '../src/lib/appearance/scheme.js'

test('theme mode normalization defaults unknown values to system', () => {
  assert.equal(normalizeThemeMode('light'), 'light')
  assert.equal(normalizeThemeMode('dark'), 'dark')
  assert.equal(normalizeThemeMode('system'), 'system')
  assert.equal(normalizeThemeMode('sepia'), 'system')
  assert.equal(normalizeThemeMode(undefined), 'system')
})

test('resolveColorScheme resolves system from the platform preference', () => {
  assert.equal(resolveColorScheme('light', true), 'light')
  assert.equal(resolveColorScheme('dark', false), 'dark')
  assert.equal(resolveColorScheme('system', true), 'dark')
  assert.equal(resolveColorScheme('system', false), 'light')
  assert.equal(resolveColorScheme(undefined, true), 'dark')
  assert.equal(resolveColorScheme('bogus', false), 'light')
})

test('applyRootTheme always sets the explicit resolved scheme and records the preference', () => {
  const root = { dataset: {}, style: {} }
  assert.deepEqual(applyRootTheme({ root, mode: 'system', systemPrefersDark: true }), { mode: 'system', scheme: 'dark' })
  assert.equal(root.dataset.theme, 'dark')
  assert.equal(root.dataset.themePreference, 'system')
  assert.equal(root.style.colorScheme, 'dark')

  assert.deepEqual(applyRootTheme({ root, mode: 'system', systemPrefersDark: false }), { mode: 'system', scheme: 'light' })
  assert.equal(root.dataset.theme, 'light')
  assert.equal(root.dataset.themePreference, 'system')
  assert.equal(root.style.colorScheme, 'light')

  applyRootTheme({ root, mode: 'dark', systemPrefersDark: false })
  assert.equal(root.dataset.theme, 'dark')
  assert.equal(root.dataset.themePreference, 'dark')
})

test('applyRootTheme syncs every theme-color meta with the resolved page background', () => {
  const root = { dataset: {}, style: {} }
  const metas = Array.from({ length: 2 }, () => ({
    content: '',
    setAttribute (name, value) {
      if (name === 'content') this.content = value
    }
  }))
  const doc = {
    querySelectorAll: (selector) => selector === 'meta[name="theme-color"]' ? metas : []
  }
  const colors = () => metas.map((meta) => meta.content)

  applyRootTheme({ root, mode: 'system', systemPrefersDark: false, doc })
  assert.equal(root.dataset.theme, 'light')
  assert.deepEqual(colors(), [THEME_BACKGROUND_COLORS.light, THEME_BACKGROUND_COLORS.light])

  applyRootTheme({ root, mode: 'system', systemPrefersDark: true, doc })
  assert.equal(root.dataset.theme, 'dark')
  assert.deepEqual(colors(), [THEME_BACKGROUND_COLORS.dark, THEME_BACKGROUND_COLORS.dark])

  // Explicit overrides win even when they disagree with the OS scheme.
  applyRootTheme({ root, mode: 'dark', systemPrefersDark: false, doc })
  assert.equal(root.dataset.theme, 'dark')
  assert.deepEqual(colors(), [THEME_BACKGROUND_COLORS.dark, THEME_BACKGROUND_COLORS.dark])
  applyRootTheme({ root, mode: 'light', systemPrefersDark: true, doc })
  assert.equal(root.dataset.theme, 'light')
  assert.deepEqual(colors(), [THEME_BACKGROUND_COLORS.light, THEME_BACKGROUND_COLORS.light])

  // No document (unit/Node contexts) is a safe no-op.
  assert.equal(applyThemeColor('dark', null), THEME_BACKGROUND_COLORS.dark)
  assert.equal(applyThemeColor('light', null), THEME_BACKGROUND_COLORS.light)
})

test('readNativeScheme and readNativeDarkMode read the Appearance bridge and fail soft on web', async () => {
  assert.equal(await readNativeDarkMode({}), null)
  assert.equal(await readNativeScheme({}), null)
  const windowFor = (result) => ({
    Capacitor: { Plugins: { Appearance: { systemTheme: async () => result } } }
  })
  assert.equal(await readNativeDarkMode(windowFor({ dark: true })), true)
  assert.equal(await readNativeDarkMode(windowFor({ dark: false })), false)
  assert.deepEqual(await readNativeScheme(windowFor({ dark: true, authoritative: true })), { dark: true, authoritative: true })
  assert.deepEqual(await readNativeScheme(windowFor({ dark: false })), { dark: false, authoritative: false })
  assert.equal(await readNativeDarkMode(windowFor({})), null)
  assert.equal(await readNativeScheme(windowFor({})), null)
  assert.equal(await readNativeScheme({
    Capacitor: { Plugins: { Appearance: { systemTheme: async () => { throw new Error('bridge unavailable') } } } }
  }), null)
})

test('watchSystemColorScheme listens for media changes and cleans up', () => {
  const listeners = new Set()
  const query = {
    matches: false,
    addEventListener: (_name, handler) => listeners.add(handler),
    removeEventListener: (_name, handler) => listeners.delete(handler)
  }
  const windowRef = { matchMedia: (value) => value === '(prefers-color-scheme: dark)' ? query : null }
  assert.equal(prefersDarkScheme(windowRef), false)
  const seen = []
  const stop = watchSystemColorScheme((dark) => seen.push(dark), windowRef)
  assert.equal(listeners.size, 1)
  query.matches = true
  for (const listener of listeners) listener()
  assert.deepEqual(seen, [true])
  stop()
  assert.equal(listeners.size, 0)
})
