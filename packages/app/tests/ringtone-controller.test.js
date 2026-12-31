import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createRingtoneController } from '../src/lib/calls/ringtone-controller.js'

const makeAudio = () => ({
  paused: true,
  stopped: 0,
  play () { this.paused = false; return Promise.resolve() },
  pause () { this.paused = true; this.stopped += 1 },
  removeAttribute () {},
  load () {},
  addEventListener () {}
})

test('stop pauses an active web ringtone synchronously before the queue drains', async () => {
  const audio = makeAudio()
  const controller = createRingtoneController({
    startNative: async () => false,
    playWeb: () => { audio.play(); return audio },
    stopWeb: (entry) => entry.pause()
  })
  await controller.start({ sound: 'default', loop: true })
  assert.equal(audio.paused, false)

  const stopping = controller.stop()
  assert.equal(audio.paused, true)
  assert.equal(audio.stopped, 1)
  await stopping
})

test('a stop during a pending native start still stops the late native start', async () => {
  let resolveStart
  let nativeStops = 0
  let webPlays = 0
  const controller = createRingtoneController({
    startNative: () => new Promise((resolve) => { resolveStart = resolve }),
    stopNative: async () => { nativeStops += 1 },
    playWeb: () => { webPlays += 1; return makeAudio() }
  })
  const starting = controller.start({ sound: 'default', loop: true })
  await Promise.resolve()
  await Promise.resolve()
  const stopping = controller.stop()
  assert.ok(nativeStops >= 1)
  resolveStart(true)
  await starting
  await stopping
  assert.ok(nativeStops >= 2)
  assert.equal(webPlays, 0)
})

test('a superseded web start is stopped and its abort signal winds down the media', async () => {
  const first = makeAudio()
  const second = makeAudio()
  const audios = [first, second]
  const signals = []
  const controller = createRingtoneController({
    startNative: async () => false,
    playWeb: (_sound, { signal }) => {
      signals.push(signal)
      const audio = audios.shift()
      audio.play()
      return audio
    },
    stopWeb: (entry) => entry.pause()
  })
  await controller.start({ sound: 'default', loop: true })
  await controller.start({ sound: 'default', loop: true })
  assert.equal(first.paused, true)
  assert.equal(first.stopped, 1)
  assert.equal(second.paused, false)
  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)
  await controller.stop()
  assert.equal(second.paused, true)
  assert.equal(signals[1].aborted, true)
})
