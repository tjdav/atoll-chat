import assert from 'node:assert/strict'
import { test } from 'node:test'

import { callLayout, focusOrder } from '../src/lib/calls/layout.js'

test('one-to-one calls keep the big stage in voice and video', () => {
  assert.equal(callLayout(), 'voice-1to1')
  assert.equal(callLayout({ remoteCount: 1 }), 'voice-1to1')
  assert.equal(callLayout({ remoteCount: 1, isVideoMode: true }), 'video-1to1')
  assert.equal(callLayout({ hasLocalVideo: true }), 'video-1to1')
})

test('group calls use the grid, with an audio-only variant for voice', () => {
  assert.equal(callLayout({ remoteCount: 2 }), 'voice-group')
  assert.equal(callLayout({ remoteCount: 5, isVideoMode: true }), 'video-group-grid')
  assert.equal(callLayout({ remoteCount: 3, hasLocalVideo: true }), 'voice-group')
})

test('focus order keeps a pin and lists the rest in the filmstrip', () => {
  assert.deepEqual(focusOrder([]), { main: null, strip: [] })
  assert.deepEqual(focusOrder(['a', 'b', 'c']), { main: 'a', strip: ['b', 'c'] })
  assert.deepEqual(focusOrder(['a', 'b', 'c'], 'b'), { main: 'b', strip: ['a', 'c'] })
  // A pin for someone who left is ignored.
  assert.deepEqual(focusOrder(['a', 'b'], 'gone'), { main: 'a', strip: ['b'] })
  // Duplicate keys collapse.
  assert.deepEqual(focusOrder(['a', 'a', 'b']), { main: 'a', strip: ['b'] })
})
