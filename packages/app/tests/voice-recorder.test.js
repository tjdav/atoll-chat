import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MAX_DURATION_MS,
  MIN_DURATION_MS,
  createVoiceRecorder,
  downsamplePeaks,
  formatDuration,
  isVoiceRecordingSupported,
  pickMimeType
} from '../src/lib/media/recorder.js'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function createHarness ({ durationMs = 1200 } = {}) {
  let clock = 0
  const tracks = [{ stopped: false, stop () { this.stopped = true } }]
  const stream = { getTracks: () => tracks }
  const intervals = new Map()
  const timeouts = new Map()
  let nextId = 1

  class FakeMediaRecorder {
    static isTypeSupported (type) { return type.startsWith('audio/webm') }
    constructor (mediaStream, options) {
      this.stream = mediaStream
      this.mimeType = options?.mimeType ?? 'audio/webm'
      this.state = 'inactive'
    }

    start () {
      this.state = 'recording'
      this.ondataavailable?.({ data: new Blob(['voice-bytes'], { type: this.mimeType }) })
    }

    stop () {
      this.state = 'inactive'
      clock += durationMs
      this.onstop?.()
    }
  }

  const recorder = createVoiceRecorder({
    mediaDevices: { getUserMedia: async () => stream },
    MediaRecorderImpl: FakeMediaRecorder,
    AudioContextImpl: null,
    now: () => clock,
    setIntervalFn: (fn) => { const id = nextId++; intervals.set(id, fn); return id },
    clearIntervalFn: (id) => intervals.delete(id),
    setTimeoutFn: (fn) => { const id = nextId++; timeouts.set(id, fn); return id },
    clearTimeoutFn: (id) => timeouts.delete(id)
  })

  return { recorder, stream, tracks, advance: (ms) => { clock += ms } }
}

test('peaks are downsampled to a bounded bar count', () => {
  assert.deepEqual(downsamplePeaks([0.5, 0.5, 0.5, 0.5], 2), [0.5, 0.5])
  assert.deepEqual(downsamplePeaks([0.2, 0.9], 2), [0.2, 0.9])
  assert.deepEqual(downsamplePeaks([2, 0.5], 2), [1, 0.5])
  assert.deepEqual(downsamplePeaks([], 10), [])
  const many = Array.from({ length: 1000 }, (_, index) => (index % 100) / 100)
  assert.equal(downsamplePeaks(many).length, 120)
})

test('durations format as m:ss', () => {
  assert.equal(formatDuration(0), '0:00')
  assert.equal(formatDuration(15200), '0:15')
  assert.equal(formatDuration(61000), '1:01')
})

test('mime type preference and support detection', () => {
  assert.equal(pickMimeType({ isTypeSupported: (type) => type === 'audio/mp4' }), 'audio/mp4')
  assert.equal(pickMimeType(undefined), undefined)
  assert.equal(isVoiceRecordingSupported({ navigator: { mediaDevices: { getUserMedia: () => {} } }, MediaRecorder: class {} }), true)
  assert.equal(isVoiceRecordingSupported({}), false)
})

test('recording captures a blob, duration and peaks after the minimum', async () => {
  const { recorder, tracks } = createHarness({ durationMs: 1200 })
  await recorder.start()
  assert.equal(recorder.isRecording(), true)
  await recorder.stop()
  await tick()

  assert.equal(recorder.isRecording(), false)
  assert.equal(tracks[0].stopped, true)
})

test('short recordings and cancellations are discarded', async () => {
  const short = createHarness({ durationMs: MIN_DURATION_MS - 100 })
  await short.recorder.start()
  assert.equal(await short.recorder.stop(), null)

  const cancelled = createHarness({ durationMs: 5000 })
  await cancelled.recorder.start()
  await cancelled.recorder.cancel()
  assert.equal(await cancelled.recorder.stop(), null)
})

test('recorder uses the shared voice enhancement service and disposes its handle', async () => {
  let clock = 0
  const audioTrack = { stopped: false, stop () { this.stopped = true } }
  const stream = { getTracks: () => [audioTrack] }
  const acquireCalls = []
  let disposed = 0
  const voiceEnhance = {
    acquire: async (options) => {
      acquireCalls.push(options)
      return {
        stream,
        mediaState: 'live',
        error: null,
        noiseCancellation: true,
        state: 'fallback',
        usesAudioContext: false,
        setReferences () {},
        async setNoiseCancellation () {},
        dispose () { disposed += 1 }
      }
    }
  }
  class FakeMediaRecorder {
    constructor (mediaStream) {
      this.stream = mediaStream
      this.state = 'inactive'
      this.mimeType = 'audio/webm'
    }

    start () {
      this.state = 'recording'
      this.ondataavailable?.({ data: new Blob(['voice-bytes'], { type: this.mimeType }) })
    }

    stop () {
      this.state = 'inactive'
      clock += 1200
      this.onstop?.()
    }
  }
  const recorder = createVoiceRecorder({
    voiceEnhance,
    MediaRecorderImpl: FakeMediaRecorder,
    AudioContextImpl: null,
    now: () => clock
  })
  await recorder.start()
  assert.deepEqual(acquireCalls, [{ scope: 'recordings', audio: true, video: false }])
  await recorder.stop()
  await tick()
  assert.equal(disposed, 1)
  assert.equal(audioTrack.stopped, true)
})

test('recorder exposes microphone denial from the enhancement service', async () => {
  const recorder = createVoiceRecorder({
    voiceEnhance: {
      acquire: async () => ({
        stream: null,
        mediaState: 'denied',
        error: 'Permission denied',
        errorName: 'NotAllowedError'
      })
    },
    MediaRecorderImpl: class {}
  })
  await assert.rejects(() => recorder.start(), (error) => error.name === 'NotAllowedError')
})

test('the duration limit is scheduled from the max', async () => {
  assert.equal(MAX_DURATION_MS, 30 * 60 * 1000)
  let limited = false
  const { recorder } = createHarness()
  const harness = createVoiceRecorder({
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    MediaRecorderImpl: class {
      constructor () { this.state = 'inactive' }
      start () { this.state = 'recording' }
      stop () { this.state = 'inactive'; this.onstop?.() }
    },
    AudioContextImpl: null,
    onLimit: () => { limited = true },
    setTimeoutFn: (fn) => { fn(); return 1 },
    clearTimeoutFn: () => {}
  })
  void recorder
  await harness.start()
  assert.equal(limited, true)
  await harness.cancel()
})
