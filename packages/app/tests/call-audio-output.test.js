import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  applyAudioOutput,
  pickOutputDevice,
  resetNativeCallAudio,
  routeCallAudio,
  setNativeSpeaker
} from '../src/lib/calls/audio-output.js'

const devices = [
  { kind: 'audioinput', deviceId: 'mic' },
  { kind: 'audiooutput', deviceId: 'default' },
  { kind: 'audiooutput', deviceId: 'headset' }
]

test('pickOutputDevice uses the default for the speaker and another output otherwise', () => {
  assert.equal(pickOutputDevice(devices, true).deviceId, 'default')
  assert.equal(pickOutputDevice(devices, false).deviceId, 'headset')
  // Platforms without a speaker toggle stay on the system output.
  assert.equal(pickOutputDevice(devices, false, { allowAlternateOutput: false }).deviceId, 'default')
  // No alternative output: leave the element alone rather than forcing one.
  assert.equal(pickOutputDevice([{ kind: 'audiooutput', deviceId: 'default' }], false), null)
  assert.equal(pickOutputDevice([], true), null)
})

test('applyAudioOutput only works on elements that support setSinkId', async () => {
  const calls = []
  const sinkable = { setSinkId: async (id) => { calls.push(id) } }
  assert.equal(await applyAudioOutput(sinkable, 'headset'), true)
  assert.deepEqual(calls, ['headset'])
  assert.equal(await applyAudioOutput({}, 'headset'), false)
  assert.equal(await applyAudioOutput(sinkable, null), false)
  const failing = { setSinkId: async () => { throw new Error('not allowed') } }
  assert.equal(await applyAudioOutput(failing, 'headset'), false)
})

test('routeCallAudio applies the chosen device to every media element', async () => {
  const sinkIds = []
  const element = () => ({ setSinkId: async (id) => { sinkIds.push(id) } })
  const root = { querySelectorAll: () => [element(), element()] }
  const routed = await routeCallAudio(root, false, { enumerateDevices: async () => devices })
  assert.equal(routed, 2)
  assert.deepEqual(sinkIds, ['headset', 'headset'])

  sinkIds.length = 0
  await routeCallAudio(root, false, { enumerateDevices: async () => devices }, { allowAlternateOutput: false })
  assert.deepEqual(sinkIds, ['default', 'default'])

  // No media devices API: nothing changes.
  assert.equal(await routeCallAudio(root, true, {}), 0)
})

test('native CallAudio bridge sets the speaker route and resets after a call', async () => {
  const calls = []
  const previousWindow = globalThis.window
  globalThis.window = {
    Capacitor: {
      Plugins: {
        CallAudio: {
          setSpeaker: async (opts) => { calls.push(['speaker', opts.enabled]) },
          reset: async () => { calls.push(['reset']) }
        }
      }
    }
  }
  try {
    assert.equal(await setNativeSpeaker(true), true)
    assert.equal(await setNativeSpeaker(false), true)
    assert.equal(await resetNativeCallAudio(), true)
    assert.deepEqual(calls, [['speaker', true], ['speaker', false], ['reset']])

    globalThis.window = {}
    assert.equal(await setNativeSpeaker(true), false)
    assert.equal(await resetNativeCallAudio(), false)

    globalThis.window = {
      Capacitor: {
        Plugins: {
          CallAudio: {
            setSpeaker: async () => { throw new Error('denied') },
            reset: async () => { throw new Error('denied') }
          }
        }
      }
    }
    assert.equal(await setNativeSpeaker(true), false)
    assert.equal(await resetNativeCallAudio(), false)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
