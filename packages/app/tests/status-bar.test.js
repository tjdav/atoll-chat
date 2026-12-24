import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  compositeColor,
  contrastRatio,
  parseCssColor,
  relativeLuminance,
  resolveStatusBarStyle,
  resolveStatusBarStyleForDocument,
  statusBarStyleForColor,
  statusBarStyleForScheme
} from '../src/lib/appearance/status-bar.js'

test('status bar color parsing, compositing and WCAG luminance', () => {
  assert.deepEqual(parseCssColor('#fff'), { r: 255, g: 255, b: 255, a: 1 })
  assert.deepEqual(parseCssColor('rgba(17, 34, 51, 0.5)'), { r: 17, g: 34, b: 51, a: 0.5 })
  assert.deepEqual(parseCssColor('transparent'), { r: 0, g: 0, b: 0, a: 0 })
  assert.deepEqual(
    compositeColor({ r: 17, g: 34, b: 51, a: 0.5 }, '#ffffff'),
    { r: 136, g: 144.5, b: 153, a: 1 }
  )
  assert.equal(relativeLuminance('#000000'), 0)
  assert.equal(relativeLuminance('#ffffff'), 1)
  assert.ok(contrastRatio('#111111', '#ffffff') > 18)
})

test('status bar style mapping always chooses the contrasting icon color', () => {
  // Capacitor's LIGHT style means dark icons on a light background.
  assert.equal(statusBarStyleForColor('#ffffff'), 'LIGHT')
  assert.equal(statusBarStyleForColor('#f5f5f5'), 'LIGHT')
  assert.equal(statusBarStyleForColor('#111111'), 'DARK')
  assert.equal(statusBarStyleForColor('#1a1a1a'), 'DARK')
  assert.equal(statusBarStyleForScheme('light'), 'LIGHT')
  assert.equal(statusBarStyleForScheme('dark'), 'DARK')
  assert.equal(statusBarStyleForScheme('only dark'), 'DARK')
  assert.equal(statusBarStyleForScheme('light dark'), null)
  assert.equal(statusBarStyleForScheme('normal'), null)
})

test('status bar style resolution prefers color-scheme but falls back to luminance', () => {
  assert.equal(resolveStatusBarStyle({ colorScheme: 'dark', backgroundColor: '#ffffff' }), 'DARK')
  assert.equal(resolveStatusBarStyle({ colorScheme: 'light', backgroundColor: '#111111' }), 'LIGHT')
  assert.equal(resolveStatusBarStyle({ colorScheme: 'light dark', backgroundColor: '#101010' }), 'DARK')
  assert.equal(resolveStatusBarStyle({ colorScheme: 'normal', backgroundColor: '#fefefe' }), 'LIGHT')
  assert.equal(resolveStatusBarStyle({ colorScheme: '', systemPrefersDark: true }), 'DARK')
  assert.equal(resolveStatusBarStyle({ colorScheme: '', systemPrefersDark: false }), 'LIGHT')
})

test('document sampling follows the actual surface under the status bar', () => {
  const styles = new Map()
  const makeNode = (name, { colorScheme, backgroundColor, parentElement = null }) => {
    const node = {
      nodeType: 1,
      name,
      parentElement,
      style: {},
      appendChild () {},
      remove () {},
      getBoundingClientRect: () => ({ height: 24 })
    }
    styles.set(node, { colorScheme, backgroundColor })
    return node
  }
  const root = makeNode('html', { colorScheme: 'light', backgroundColor: 'rgb(255, 255, 255)' })
  const body = makeNode('body', { colorScheme: 'light', backgroundColor: 'rgb(255, 255, 255)' }, root)
  const top = makeNode('section', { colorScheme: 'dark', backgroundColor: 'rgb(17, 17, 17)' }, body)
  root.clientWidth = 390
  root.clientHeight = 844
  const doc = {
    documentElement: root,
    body,
    readyState: 'complete',
    createElement: () => ({ style: {}, getBoundingClientRect: () => ({ height: 24 }), remove () {} }),
    elementsFromPoint: () => [top, body, root]
  }
  const win = {
    innerWidth: 390,
    innerHeight: 844,
    getComputedStyle: (node) => styles.get(node) ?? { colorScheme: 'normal', backgroundColor: 'rgba(0, 0, 0, 0)' },
    matchMedia: () => ({ matches: false })
  }
  assert.equal(resolveStatusBarStyleForDocument(doc, win), 'DARK')

  styles.set(top, { colorScheme: 'light', backgroundColor: 'rgb(245, 245, 245)' })
  assert.equal(resolveStatusBarStyleForDocument(doc, win), 'LIGHT')

  // An ambiguous scheme falls back to the actual composited background.
  styles.set(top, { colorScheme: 'normal', backgroundColor: 'rgba(0, 0, 0, 0)' })
  const darkRoot = makeNode('html', { colorScheme: 'normal', backgroundColor: 'rgb(20, 20, 20)' })
  const darkBody = makeNode('body', { colorScheme: 'normal', backgroundColor: 'rgba(0, 0, 0, 0)' }, darkRoot)
  const darkDoc = {
    documentElement: darkRoot,
    body: darkBody,
    readyState: 'complete',
    createElement: () => ({ style: {}, getBoundingClientRect: () => ({ height: 24 }), remove () {} }),
    elementsFromPoint: () => [darkBody, darkRoot]
  }
  const darkStyles = new Map([[darkRoot, { colorScheme: 'normal', backgroundColor: 'rgb(20, 20, 20)' }], [darkBody, { colorScheme: 'normal', backgroundColor: 'rgba(0, 0, 0, 0)' }]])
  const darkWin = { ...win, getComputedStyle: (node) => darkStyles.get(node) ?? { colorScheme: 'normal', backgroundColor: 'rgba(0, 0, 0, 0)' } }
  assert.equal(resolveStatusBarStyleForDocument(darkDoc, darkWin), 'DARK')
})
