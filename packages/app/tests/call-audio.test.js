import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  attachCallAudioStream,
  isCallAudioFallbackActive,
  resetCallAudio,
  resumeCallAudio,
  setCallAudioOutput,
  unlockCallAudio
} from '../src/lib/calls/call-audio.js'

class FakeAudioContext {
  constructor () {
    this.state = 'suspended'
    this.destination = { id: 'destination' }
    this.sources = []
    this.resumes = 0
    this.closes = 0
    this.sinkIds = []
  }

  resume () {
    this.resumes += 1
    this.state = 'running'
    return Promise.resolve()
  }

  createMediaStreamSource (stream) {
    const source = {
      stream,
      connected: false,
      disconnected: false,
      destination: null,
      connect (destination) {
        source.connected = true
        source.destination = destination
      },
      disconnect () {
        source.disconnected = true
      }
    }
    this.sources.push(source)
    return source
  }

  async setSinkId (id) {
    this.sinkIds.push(id)
  }

  close () {
    this.closes += 1
    this.state = 'closed'
    return Promise.resolve()
  }
}

test('unlockCallAudio creates and resumes a context from the call gesture', () => {
  try {
    const context = unlockCallAudio({ AudioContextImpl: FakeAudioContext })
    assert.ok(context instanceof FakeAudioContext)
    assert.equal(context.state, 'running')
    assert.equal(context.resumes, 1)
    assert.equal(unlockCallAudio({ AudioContextImpl: FakeAudioContext }), context)
    assert.equal(context.resumes, 1)
  } finally {
    resetCallAudio()
  }
})

test('attachCallAudioStream routes remote audio through Web Audio idempotently', () => {
  try {
    const audioTracks = [{ id: 'a1' }]
    const stream = { getAudioTracks: () => audioTracks }
    const context = unlockCallAudio({ AudioContextImpl: FakeAudioContext })
    assert.equal(attachCallAudioStream(stream, { AudioContextImpl: FakeAudioContext }), true)
    assert.equal(isCallAudioFallbackActive(stream), true)
    assert.equal(context.sources.length, 1)
    assert.equal(context.sources[0].connected, true)
    assert.equal(context.sources[0].destination, context.destination)

    assert.equal(attachCallAudioStream(stream, { AudioContextImpl: FakeAudioContext }), true)
    assert.equal(context.sources.length, 1)

    audioTracks.push({ id: 'a2' })
    assert.equal(attachCallAudioStream(stream, { AudioContextImpl: FakeAudioContext }), true)
    assert.equal(context.sources.length, 2)
    assert.equal(context.sources[0].disconnected, true)
    assert.equal(attachCallAudioStream({ getAudioTracks: () => [] }), false)
  } finally {
    resetCallAudio()
  }
})

test('resetCallAudio disconnects sources and closes the context', () => {
  const context = unlockCallAudio({ AudioContextImpl: FakeAudioContext })
  const stream = { getAudioTracks: () => [{ id: 'a1' }] }
  attachCallAudioStream(stream, { AudioContextImpl: FakeAudioContext })
  resetCallAudio()
  assert.equal(context.sources[0].disconnected, true)
  assert.equal(context.closes, 1)
  assert.equal(isCallAudioFallbackActive(stream), false)
})

test('setCallAudioOutput applies the selected sink to the fallback context', async () => {
  try {
    const context = unlockCallAudio({ AudioContextImpl: FakeAudioContext })
    assert.equal(await setCallAudioOutput('headset'), true)
    assert.deepEqual(context.sinkIds, ['headset'])

    resetCallAudio()
    await setCallAudioOutput('')
    const next = unlockCallAudio({ AudioContextImpl: FakeAudioContext })
    assert.deepEqual(next.sinkIds, [])
    resumeCallAudio()
    assert.equal(next.state, 'running')
  } finally {
    resetCallAudio()
  }
})

test('attachCallAudioStream ignores aborted signals and detach removes a stream', async () => {
  const { detachCallAudioStream } = await import('../src/lib/calls/call-audio.js')
  const disconnected = []
  class FakeAudioContext {
    constructor () { this.state = 'running' }
    createMediaStreamSource () { return { connect () {}, disconnect () { disconnected.push(true) } } }
  }
  const controller = new AbortController()
  controller.abort()
  const stream = { getAudioTracks: () => [{ id: 't1' }] }
  assert.equal(attachCallAudioStream(stream, { AudioContextImpl: FakeAudioContext, signal: controller.signal }), false)
  const live = new AbortController()
  assert.equal(attachCallAudioStream(stream, { AudioContextImpl: FakeAudioContext, signal: live.signal }), true)
  assert.equal(isCallAudioFallbackActive(stream), true)
  assert.equal(detachCallAudioStream(stream), true)
  assert.equal(isCallAudioFallbackActive(stream), false)
  assert.ok(disconnected.length > 0)
  resetCallAudio()
})
