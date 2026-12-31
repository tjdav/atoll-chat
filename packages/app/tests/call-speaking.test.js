import assert from 'node:assert/strict'
import { test } from 'node:test'

import { watchSpeaking } from '../src/lib/calls/speaking.js'

const createHarness = () => {
  const data = new Uint8Array(8)
  const frames = []
  let closed = false
  let now = 0
  const context = {
    createMediaStreamSource: () => ({ connect () {}, disconnect () {} }),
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
    setNow: (value) => { now = value },
    now: () => now,
    AudioContextImpl: function () { return context },
    requestFrame: (callback) => { frames.push(callback); return frames.length },
    cancelFrame: () => { frames.length = 0 }
  }
}

test('speaking transitions follow the audio energy around the threshold', () => {
  const harness = createHarness()
  const seen = []
  const levels = []
  const watcher = watchSpeaking({ getAudioTracks: () => [{}] }, {
    AudioContextImpl: harness.AudioContextImpl,
    onSpeaking: (value) => seen.push(value),
    onLevel: (level) => levels.push(level),
    requestFrame: harness.requestFrame,
    cancelFrame: harness.cancelFrame,
    now: harness.now,
    onsetMs: 0,
    holdMs: 0
  })

  harness.data.fill(80)
  harness.frames.shift()()
  harness.data.fill(0)
  for (let i = 0; i < 40 && watcher.isSpeaking(); i += 1) harness.frames.shift()()
  assert.deepEqual(seen, [true, false])
  assert.ok(levels.every((level) => level >= 0 && level <= 1))
  watcher.stop()
  assert.equal(harness.isClosed(), true)
})

test('speaking uses a hold time before clearing and reports smoothed levels', () => {
  const harness = createHarness()
  const seen = []
  const watcher = watchSpeaking({ getAudioTracks: () => [{}] }, {
    AudioContextImpl: harness.AudioContextImpl,
    onSpeaking: (value) => seen.push(value),
    requestFrame: harness.requestFrame,
    cancelFrame: harness.cancelFrame,
    now: harness.now,
    onsetMs: 0,
    holdMs: 180
  })

  harness.data.fill(90)
  harness.frames.shift()()
  assert.equal(watcher.isSpeaking(), true)
  harness.data.fill(0)
  harness.setNow(500)
  // Let the smoothed level decay below release; hold keeps speaking true.
  for (let i = 0; i < 40; i += 1) harness.frames.shift()()
  assert.deepEqual(seen, [true])
  harness.setNow(750)
  harness.frames.shift()()
  assert.deepEqual(seen, [true, false])
  assert.ok(watcher.getLevel() < 0.2)
  watcher.stop()
})

test('a stream without audio or a speech engine is a no-op', () => {
  const seen = []
  watchSpeaking({ getAudioTracks: () => [] }, { onSpeaking: (v) => seen.push(v) }).stop()
  watchSpeaking(null, { AudioContextImpl: null, onSpeaking: (v) => seen.push(v) }).stop()
  assert.deepEqual(seen, [])
})

test('a shared audio context is not closed by watchSpeaking', () => {
  const harness = createHarness()
  let closed = false
  const shared = {
    createMediaStreamSource: () => ({ connect () {}, disconnect () {} }),
    createAnalyser: () => ({
      fftSize: 0,
      frequencyBinCount: 8,
      getByteFrequencyData: (target) => target.fill(0),
      connect () {}
    }),
    close: () => { closed = true }
  }
  const watcher = watchSpeaking({ getAudioTracks: () => [{}] }, {
    audioContext: shared,
    requestFrame: harness.requestFrame,
    cancelFrame: harness.cancelFrame
  })
  watcher.stop()
  assert.equal(closed, false)
})
