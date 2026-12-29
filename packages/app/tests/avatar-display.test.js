import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bindUserAvatar, initialsForName } from '../src/lib/profile/avatar-display.js'

function fakeElement() {
  const listeners = new Map()
  return {
    hidden: true,
    textContent: '',
    attrs: new Map(),
    get src() { return this.attrs.get('src') ?? '' },
    set src(value) { this.attrs.set('src', String(value)) },
    setAttribute(name, value) { this.attrs.set(name, String(value)) },
    removeAttribute(name) {
      this.attrs.delete(name)
    },
    getAttribute(name) { return this.attrs.get(name) ?? null },
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(cb)
    },
    emit(type) { for (const cb of listeners.get(type) ?? []) cb({}) }
  }
}

test('initials fall back nicely for names and empty labels', () => {
  assert.equal(initialsForName('Alice Morgan'), 'AM')
  assert.equal(initialsForName('megafifi'), 'ME')
  assert.equal(initialsForName(''), '?')
})

test('bindUserAvatar shows initials until the image loads and falls back on error', async () => {
  let resolveAvatar
  let changeHandler = null
  const chat = {
    userAvatar: () => new Promise((resolve) => { resolveAvatar = resolve }),
    onUserAvatarChange: (callback) => {
      changeHandler = callback
      return () => {}
    }
  }
  const img = fakeElement()
  const initials = fakeElement()
  const root = fakeElement()
  const controller = new AbortController()
  bindUserAvatar({
    chat,
    userId: 'u1',
    name: 'Alice Morgan',
    img,
    initialsEl: initials,
    rootEl: root,
    signal: controller.signal
  })
  assert.equal(initials.textContent, 'AM')
  assert.equal(initials.hidden, false)
  assert.equal(img.hidden, true)

  resolveAvatar('blob:avatar-1')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(img.src, 'blob:avatar-1')
  assert.equal(img.hidden, false)
  assert.equal(initials.hidden, true)
  assert.equal(root.getAttribute('data-has-avatar'), 'true')

  img.emit('error')
  assert.equal(img.hidden, true)
  assert.equal(initials.hidden, false)
  assert.equal(root.getAttribute('data-has-avatar'), null)

  chat.userAvatar = async () => 'blob:avatar-2'
  changeHandler('u1')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(img.src, 'blob:avatar-2')
  assert.equal(initials.hidden, true)

  chat.userAvatar = async () => ''
  changeHandler('u1')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(img.hidden, true)
  assert.equal(initials.hidden, false)
  controller.abort()
})
