import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  STREAM_INITIAL_PREFETCH_BYTES,
  STREAM_MAX_INITIAL_PREBUFFER_BYTES,
  STREAM_MAX_LOOKAHEAD_BYTES,
  STREAM_MAX_PREBUFFER_BYTES,
  STREAM_PREFETCH_LOOKAHEAD_BYTES,
  STREAM_REFILL_MAX_BYTES,
  STREAM_REFILL_MIN_BYTES,
  initialStreamPrebuffer,
  raisedStreamPrebuffer,
  streamByteOffset,
  streamInitialPrefetchBytes,
  streamLookaheadBytes,
  streamRefillBytes
} from '../src/lib/media/stream-prebuffer.js'

test('initial stream prebuffer targets three seconds clamped to 1-12 MiB', () => {
  const totalSize = 37_588_856
  const duration = 15.014322
  const result = initialStreamPrebuffer({ totalSize, duration })
  assert.ok(Math.abs(result.bitrate - totalSize / duration) < 1e-9)
  assert.equal(result.bytes, Math.ceil(result.bitrate * 3))

  const low = initialStreamPrebuffer({ totalSize: 20_000, duration: 1 })
  assert.equal(low.bytes, 20_000)

  const tiny = initialStreamPrebuffer({ totalSize: 10_000_000, duration: 60 })
  assert.equal(tiny.bytes, 1024 * 1024)

  const high = initialStreamPrebuffer({ totalSize: 200_000_000, duration: 30 })
  assert.equal(high.bytes, STREAM_MAX_INITIAL_PREBUFFER_BYTES)
})

test('raised prebuffer only grows when measured throughput is below bitrate', () => {
  const totalSize = 37_588_856
  const duration = 15.014322
  const bitrate = totalSize / duration
  const initial = 7_510_000
  assert.equal(raisedStreamPrebuffer({
    bytes: initial,
    bitrate,
    duration,
    totalSize,
    rateBps: bitrate * 1.2
  }), initial)
  assert.equal(raisedStreamPrebuffer({
    bytes: initial,
    bitrate,
    duration,
    totalSize,
    rateBps: Infinity
  }), initial)
  const slow = raisedStreamPrebuffer({
    bytes: initial,
    bitrate,
    duration,
    totalSize,
    rateBps: bitrate * 0.6
  })
  assert.ok(slow > initial)
  assert.ok(slow <= totalSize)
  assert.ok(slow <= STREAM_MAX_PREBUFFER_BYTES)
  const capped = raisedStreamPrebuffer({
    bytes: initial,
    bitrate: 20_000_000,
    duration: 60,
    totalSize: 500_000_000,
    rateBps: 1
  })
  assert.equal(capped, STREAM_MAX_PREBUFFER_BYTES)
  assert.equal(STREAM_MAX_PREBUFFER_BYTES, STREAM_MAX_LOOKAHEAD_BYTES)
})

test('lookahead, byte offset and refill sizing stay within stream bounds', () => {
  assert.equal(streamLookaheadBytes(100), 100)
  assert.equal(streamLookaheadBytes(100_000_000), STREAM_PREFETCH_LOOKAHEAD_BYTES)
  assert.equal(streamLookaheadBytes(100_000_000, 2_500_000), STREAM_PREFETCH_LOOKAHEAD_BYTES)
  assert.equal(streamLookaheadBytes(100_000_000, 4_000_000), 20_000_000)
  assert.equal(streamLookaheadBytes(100_000_000, 10_000_000), STREAM_MAX_LOOKAHEAD_BYTES)
  assert.equal(streamLookaheadBytes(0), STREAM_PREFETCH_LOOKAHEAD_BYTES)
  assert.equal(streamInitialPrefetchBytes(100), 100)
  assert.equal(streamInitialPrefetchBytes(100_000_000), STREAM_INITIAL_PREFETCH_BYTES)
  assert.equal(streamInitialPrefetchBytes(0), STREAM_INITIAL_PREFETCH_BYTES)

  assert.equal(streamByteOffset({ totalSize: 1000, duration: 10, seconds: 0 }), 0)
  assert.equal(streamByteOffset({ totalSize: 1000, duration: 10, seconds: 5 }), 500)
  assert.equal(streamByteOffset({ totalSize: 1000, duration: 10, seconds: 50 }), 999)
  assert.equal(streamByteOffset({ totalSize: 1000, duration: 0, seconds: 5 }), 0)

  assert.equal(streamRefillBytes({ remaining: 0, bitrate: 2_000_000 }), 0)
  assert.equal(streamRefillBytes({ remaining: 100_000, bitrate: 2_000_000 }), 100_000)
  assert.equal(streamRefillBytes({ remaining: 50_000_000, bitrate: 100_000 }), STREAM_REFILL_MIN_BYTES)
  assert.equal(streamRefillBytes({ remaining: 50_000_000, bitrate: 10_000_000 }), STREAM_REFILL_MAX_BYTES)
})
