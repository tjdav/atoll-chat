import assert from 'node:assert/strict'
import { test } from 'node:test'

import { watchSpeaking } from '../src/lib/calls/speaking.js'

const createHarness = () => {
  const data = new Uint8Array(8)
  const frames = []
  let closed = false
  const context = {
    createMediaStreamSource: () => ({ connect () {} }),
    createAnalyser: () => ({
      fftSize: 0,
      frequencyBinCount: data.length,
      getByteFrequencyData: (target) => target.set(data),
      connect () {}
    }),
    close: () => { closed = true }
  }
  return {
    data,
    frames,
    isClosed: () => closed,
    AudioContextImpl: function () { return context },
    requestFrame: (callback) => { frames.push(callback); return frames.length },
    cancelFrame: () => { frames.length = 0 }
  }
}

test('speaking transitions follow the audio energy around the threshold', () => {
  const harness = createHarness()
  const seen = []
  const watcher = watchSpeaking({ getAudioTracks: () => [{}] }, {
    AudioContextImpl: harness.AudioContextImpl,
    onSpeaking: (value) => seen.push(value),
    requestFrame: harness.requestFrame,
    cancelFrame: harness.cancelFrame
  })

  harness.data.fill(80)
  harness.frames.shift()()
  harness.data.fill(0)
  harness.frames.shift()()
  // Unchanged energy does not repeat the callback.
  harness.frames.shift()()

  assert.deepEqual(seen, [true, false])
  watcher.stop()
  assert.equal(harness.isClosed(), true)
})

test('a stream without audio or a speech engine is a no-op', () => {
  const seen = []
  watchSpeaking({ getAudioTracks: () => [] }, { onSpeaking: (v) => seen.push(v) }).stop()
  watchSpeaking(null, { AudioContextImpl: null, onSpeaking: (v) => seen.push(v) }).stop()
  assert.deepEqual(seen, [])
})
