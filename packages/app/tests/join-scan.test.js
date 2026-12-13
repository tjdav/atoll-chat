import assert from 'node:assert/strict'
import { test } from 'node:test'

import { canScan, scanErrorKind, stopStream } from '../src/lib/join-scan.js'

test('scanning needs both a barcode detector and a camera', () => {
  const detector = class {}
  const camera = { getUserMedia: async () => null }
  assert.equal(canScan({ BarcodeDetector: detector, mediaDevices: camera }), true)
  assert.equal(canScan({ BarcodeDetector: undefined, mediaDevices: camera }), false)
  assert.equal(canScan({ BarcodeDetector: detector, mediaDevices: {} }), false)
  assert.equal(canScan({ BarcodeDetector: detector, mediaDevices: null }), false)
})

test('camera failures map to short reasons', () => {
  assert.equal(scanErrorKind({ name: 'NotAllowedError' }), 'denied')
  assert.equal(scanErrorKind({ name: 'SecurityError' }), 'denied')
  assert.equal(scanErrorKind({ name: 'NotFoundError' }), 'missing')
  assert.equal(scanErrorKind({ name: 'OverconstrainedError' }), 'missing')
  assert.equal(scanErrorKind({ name: 'AbortError' }), 'failed')
  assert.equal(scanErrorKind(null), 'failed')
})

test('stopStream stops every track and tolerates missing streams', () => {
  const stopped = []
  stopStream({ getTracks: () => [{ stop: () => stopped.push('a') }, { stop: () => stopped.push('b') }] })
  assert.deepEqual(stopped, ['a', 'b'])
  assert.doesNotThrow(() => stopStream(null))
  assert.doesNotThrow(() => stopStream({ getTracks: () => [{ stop: () => { throw new Error('x') } }] }))
})
