import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyAudioOutput, pickOutputDevice, routeCallAudio } from '../src/lib/calls/audio-output.js'

const devices = [
  { kind: 'audioinput', deviceId: 'mic' },
  { kind: 'audiooutput', deviceId: 'default' },
  { kind: 'audiooutput', deviceId: 'headset' }
]

test('pickOutputDevice uses the default for the speaker and another output otherwise', () => {
  assert.equal(pickOutputDevice(devices, true).deviceId, 'default')
  assert.equal(pickOutputDevice(devices, false).deviceId, 'headset')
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

  // No media devices API: nothing changes.
  assert.equal(await routeCallAudio(root, true, {}), 0)
})
