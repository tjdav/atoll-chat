import assert from 'node:assert/strict'
import { test } from 'node:test'

import { startTranscribeProgress, transcribeProgressEstimate } from '../src/lib/transcription/progress.js'

test('transcribe progress estimate is monotonic, duration-aware and bounded', () => {
  const values = [0, 100, 500, 1000, 2000, 5000, 30000].map((ms) => transcribeProgressEstimate(ms, 2000))
  assert.equal(values[0], 0)
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i] > values[i - 1])
    assert.ok(values[i] <= 0.95)
  }
  assert.ok(transcribeProgressEstimate(1000, 2000) > transcribeProgressEstimate(1000, 30000))
})

test('transcribe progress tracker emits advancing updates and stops cleanly', async () => {
  let clock = 0
  const progress = []
  const tracker = startTranscribeProgress({
    durationMs: 2000,
    intervalMs: 10,
    now: () => clock,
    onProgress: (event) => progress.push(event)
  })
  assert.equal(progress[0].stage, 'transcribing')
  assert.equal(progress[0].progress, 0)
  clock = 100
  await new Promise((resolve) => setTimeout(resolve, 25))
  clock = 500
  await new Promise((resolve) => setTimeout(resolve, 25))
  tracker.stop()
  const count = progress.length
  assert.ok(count >= 3)
  assert.ok(progress[count - 1].progress > progress[0].progress)
  assert.ok(progress.every((event) => event.stage === 'transcribing' && event.progress <= 0.95))
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(progress.length, count)
})
