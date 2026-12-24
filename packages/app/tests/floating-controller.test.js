import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  assertFloatingType,
  createFloatingController,
  FLOATING_MOTION,
  FLOATING_PLACEMENTS,
  FLOATING_TIERS,
  MODAL_TYPES,
  surfacesToClose
} from '../src/lib/floating/controller.js'

test('floating tiers match the specification', () => {
  assert.deepEqual(FLOATING_TIERS, {
    tooltip: 100,
    dropdown: 200,
    popover: 300,
    autocomplete: 300,
    picker: 300,
    contextmenu: 400,
    drawer: 500,
    sheet: 600,
    modal: 700,
    toast: 800
  })
})

test('every type has a placement and a motion', () => {
  for (const type of Object.keys(FLOATING_TIERS)) {
    assert.ok(FLOATING_PLACEMENTS[type], `placement for ${type}`)
    assert.ok(FLOATING_MOTION[type], `motion for ${type}`)
  }
  assert.deepEqual([...MODAL_TYPES], ['modal', 'sheet', 'drawer'])
})

test('only one exclusive surface stays open', () => {
  assert.deepEqual(surfacesToClose('dropdown', ['dropdown', 'tooltip']), [])
  assert.deepEqual(surfacesToClose('dropdown', ['popover']), ['popover'])
  assert.deepEqual(surfacesToClose('modal', ['dropdown', 'tooltip']), ['dropdown'])
  assert.deepEqual(surfacesToClose('tooltip', ['dropdown']), [])
})

test('unknown floating types are rejected', () => {
  assert.equal(assertFloatingType('dropdown'), 'dropdown')
  assert.throws(() => assertFloatingType('bogus'), /Unknown floating type/)
})

const createElement = () => ({
  dataset: {},
  style: {},
  attributes: new Map(),
  classes: [],
  children: [],
  removed: false,
  classList: {
    add (...names) { this.owner.classes.push(...names) }
  },
  append (...nodes) { this.children.push(...nodes) },
  remove () { this.removed = true },
  addEventListener () {},
  removeEventListener () {},
  setAttribute (name, value) { this.attributes.set(name, String(value)) },
  getAttribute (name) { return this.attributes.get(name) ?? null },
  hasAttribute (name) { return this.attributes.has(name) },
  querySelector () { return null },
  querySelectorAll () { return [] },
  contains () { return false },
  focus () {}
})

const element = () => {
  const el = createElement()
  el.classList.owner = el
  return el
}

test('anchored surfaces track their reference and stop on close', async () => {
  const doc = {
    body: element(),
    activeElement: null,
    createElement: () => element(),
    addEventListener () {},
    removeEventListener () {}
  }
  const trackers = []
  const cleanups = []
  const controller = createFloatingController({
    document: doc,
    compute: async () => ({ x: 10, y: 20, placement: 'bottom-start' }),
    autoUpdate: (reference, target, update) => {
      trackers.push({ reference, target, update })
      return () => cleanups.push(true)
    }
  })

  const reference = element()
  const content = element()
  const surface = await controller.open('contextmenu', { reference, content })
  assert.equal(trackers.length, 1)
  assert.equal(trackers[0].reference, reference)
  assert.equal(trackers[0].target, content)
  assert.equal(content.style.left, '10px')
  assert.equal(content.dataset.placement, 'bottom-start')

  // A scroll/resize callback re-runs the position computation.
  await trackers[0].update()

  surface.close()
  assert.deepEqual(cleanups, [true])
  assert.equal(content.removed, true)

  // Modal surfaces are centered by CSS, so they are not tracked.
  const modalContent = element()
  const modal = await controller.open('modal', { content: modalContent })
  assert.equal(trackers.length, 1)
  modal.close()
})

test('sheet and drawer surfaces ignore references and stay CSS-positioned', async () => {
  const doc = {
    body: element(),
    activeElement: null,
    createElement: () => element(),
    addEventListener () {},
    removeEventListener () {}
  }
  let computeCalls = 0
  let trackCalls = 0
  const controller = createFloatingController({
    document: doc,
    compute: async () => {
      computeCalls += 1
      return { x: 120, y: 340, placement: 'bottom-start' }
    },
    autoUpdate: () => {
      trackCalls += 1
      return () => {}
    }
  })
  const reference = element()

  const sheetContent = element()
  const sheet = await controller.open('sheet', { reference, content: sheetContent })
  assert.equal(computeCalls, 0)
  assert.equal(trackCalls, 0)
  assert.equal(sheetContent.style.left, undefined)
  assert.equal(sheetContent.style.top, undefined)
  assert.equal(sheetContent.dataset.placement, 'bottom')
  sheet.close()

  const drawerContent = element()
  const drawer = await controller.open('drawer', { reference, content: drawerContent })
  assert.equal(computeCalls, 0)
  assert.equal(trackCalls, 0)
  assert.equal(drawerContent.style.left, undefined)
  assert.equal(drawerContent.style.top, undefined)
  assert.equal(drawerContent.dataset.placement, 'left')
  drawer.close()
})

test('toggle closes an open surface for the same reference and reopens it', async () => {
  const doc = {
    body: element(),
    activeElement: null,
    createElement: () => element(),
    addEventListener () {},
    removeEventListener () {}
  }
  const controller = createFloatingController({
    document: doc,
    compute: async () => ({ x: 0, y: 0, placement: 'bottom-start' }),
    autoUpdate: () => () => {}
  })
  const reference = element()

  const first = await controller.toggle('dropdown', { reference, content: element() })
  assert.ok(first)
  assert.equal(controller.openSurfaces().length, 1)

  assert.equal(await controller.toggle('dropdown', { reference, content: element() }), null)
  assert.equal(controller.openSurfaces().length, 0)

  const reopened = await controller.toggle('dropdown', { reference, content: element() })
  assert.ok(reopened)
  reopened.close()
})

test('configuration and arrow middleware reach computePosition', async () => {
  const doc = {
    body: element(),
    activeElement: null,
    createElement: () => element(),
    addEventListener () {},
    removeEventListener () {}
  }
  const captured = []
  const controller = createFloatingController({
    document: doc,
    offset: 12,
    placements: { dropdown: 'top-end' },
    compute: async (reference, target, opts) => {
      captured.push(opts)
      return { x: 1, y: 2, placement: 'top-end', middlewareData: { arrow: { x: 3, y: 4 } } }
    },
    autoUpdate: () => () => {}
  })
  const arrowElement = element()
  const surface = await controller.open('dropdown', { reference: element(), content: element(), arrow: arrowElement })

  assert.equal(captured[0].placement, 'top-end')
  assert.equal(captured[0].middleware.length, 4)
  assert.equal(arrowElement.style.left, '3px')
  assert.equal(arrowElement.style.top, '4px')
  assert.equal(arrowElement.dataset.side, 'top')
  surface.close()
})
