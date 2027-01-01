import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  authorizeIncomingVideoVariants,
  chooseVideoRendition,
  listVideoRenditions,
  listVideoRenditionsForPlayback,
  mergeAttachmentVariantMetadata,
  nextLowerVideoRendition,
  renditionForManualPreset,
  streamMetaForRendition
} from '../src/lib/media/video-renditions.js'

const variant = (preset, bitrate, extra = {}) => ({
  preset,
  serverAttachmentId: `srv-${preset}`,
  inputKey: `key-${preset}`,
  size: Math.round((bitrate / 8) * 10),
  originalPlaintextSize: Math.round((bitrate / 8) * 10),
  paddedSize: 1_048_576,
  encryptedSize: 1_049_200,
  mimeType: 'video/mp4',
  ...extra
})

const item = {
  id: 'att-1',
  name: 'clip.mp4',
  mimeType: 'video/mp4',
  size: 5_000_000,
  originalPlaintextSize: 5_000_000,
  duration: 10,
  paddedSize: 41_943_040,
  serverAttachmentId: 'srv-primary',
  inputKey: 'key-primary',
  videoPreset: 'high',
  variants: [
    variant('small', 1_000_000),
    variant('balanced', 2_000_000)
  ]
}

test('lists renditions highest first and builds variant stream metadata', () => {
  const renditions = listVideoRenditions(item)
  assert.deepEqual(renditions.map((r) => r.preset), ['high', 'balanced', 'small'])
  assert.equal(renditions[0].primary, true)
  const meta = streamMetaForRendition(item, renditions[2])
  assert.equal(meta.serverAttachmentId, 'srv-small')
  assert.equal(meta.inputKey, 'key-small')
  assert.equal(meta.originalPlaintextSize, 1_250_000)
  assert.equal(meta.videoPreset, 'small')
})

test('manual quality falls back to the closest lower ready rendition', () => {
  const renditions = listVideoRenditions(item)
  assert.equal(renditionForManualPreset(renditions, 'small').preset, 'small')
  assert.equal(renditionForManualPreset(renditions, 'balanced').preset, 'balanced')
  const onlySmall = listVideoRenditions({ ...item, variants: [variant('small', 1_000_000)] })
  assert.equal(renditionForManualPreset(onlySmall, 'balanced').preset, 'small')
  assert.equal(renditionForManualPreset(onlySmall, 'high').preset, 'high')
  const noSmall = listVideoRenditions({ ...item, variants: [variant('balanced', 2_000_000)] })
  assert.equal(renditionForManualPreset(noSmall, 'small').preset, 'balanced')
  assert.equal(renditionForManualPreset(noSmall, 'high').preset, 'high')
})

test('auto selection requires throughput safety margin and starts low on cellular', () => {
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'wifi', downlink: 100 } }).preset, 'high')
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'wifi', downlink: 25 } }).preset, 'high')
  // 12 Mbps supports high (4 Mbps * 1.5 = 6) -> high
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'wifi', downlink: 12 } }).preset, 'high')
  // 5 Mbps supports balanced (2 * 1.5 = 3) but not high (4 * 1.5 = 6)
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'wifi', downlink: 5 } }).preset, 'balanced')
  // 2 Mbps only supports small (1 * 1.5 = 1.5)
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'wifi', downlink: 2 } }).preset, 'small')
  // Cellular starts at the lowest rendition until measured throughput proves higher.
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'cellular', downlink: 50 } }).preset, 'small')
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { type: 'cellular', downlink: 50 }, measuredRateBps: 5_000_000 }).preset, 'balanced')
  // Unknown connection starts low.
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: null }).preset, 'small')
  assert.equal(chooseVideoRendition({ item, preference: 'auto', network: { saveData: true, downlink: 100 } }).preset, 'small')
})

test('downshift returns next lower untried rendition', () => {
  const renditions = listVideoRenditions(item)
  assert.equal(nextLowerVideoRendition(renditions, 'high', ['small']).preset, 'balanced')
  assert.equal(nextLowerVideoRendition(renditions, 'balanced', []).preset, 'small')
  assert.equal(nextLowerVideoRendition(renditions, 'small', []), null)
})

test('only the original sender can append lower variant metadata', () => {
  const incoming = [variant('high', 4_000_000), variant('balanced', 2_000_000), variant('small', 1_000_000)]
  assert.deepEqual(
    authorizeIncomingVideoVariants({ senderId: 'u1', originalSenderId: 'u1', primaryPreset: 'high', variants: incoming })
      .map((entry) => entry.preset),
    ['balanced', 'small']
  )
  assert.deepEqual(
    authorizeIncomingVideoVariants({ senderId: 'u2', originalSenderId: 'u1', primaryPreset: 'high', variants: incoming }),
    []
  )
  assert.deepEqual(
    authorizeIncomingVideoVariants({ senderId: null, originalSenderId: null, primaryPreset: 'high', variants: incoming }),
    []
  )
  assert.deepEqual(
    authorizeIncomingVideoVariants({ senderId: 'u1', originalSenderId: 'u1', primaryPreset: 'small', variants: incoming }),
    []
  )
  assert.deepEqual(
    authorizeIncomingVideoVariants({ senderId: 'u1', originalSenderId: 'u1', primaryPreset: null, variants: incoming }),
    []
  )
  assert.deepEqual(
    authorizeIncomingVideoVariants({
      senderId: 'u1',
      originalSenderId: 'u1',
      primaryPreset: null,
      originalRetained: true,
      variants: incoming
    }).map((entry) => entry.preset),
    ['high', 'balanced', 'small']
  )
  assert.deepEqual(
    mergeAttachmentVariantMetadata([variant('small', 1_000_000)], [variant('balanced', 2_000_000), variant('small', 900_000)])
      .map((entry) => [entry.preset, entry.size]),
    [['balanced', 2_500_000], ['small', 1_125_000]]
  )
})


test('retained universal original primary allows same-preset fallback codec variants', () => {
  const retained = {
    ...item,
    videoPreset: null,
    videoCodec: 'avc',
    audioCodec: 'aac',
    variants: [
      variant('high', 4_000_000, { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' }),
      variant('balanced', 2_000_000, { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' }),
      variant('small', 1_000_000, { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' })
    ]
  }
  const renditions = listVideoRenditions(retained)
  assert.equal(renditions[0].primary, true)
  assert.equal(renditions[0].bitrateBps, 4_000_000)
  assert.deepEqual(renditions.slice(1).map((entry) => entry.preset), ['high', 'balanced', 'small'])
  const fallbackHigh = renditions[1]
  const streamMeta = streamMetaForRendition(retained, fallbackHigh)
  assert.equal(streamMeta.mimeType, 'video/webm')
  assert.equal(streamMeta.videoCodec, 'vp9')
  assert.equal(streamMeta.audioCodec, 'opus')
})

test('playback filtering excludes unsupported codecs and can skip an unsupported primary', () => {
  const withCodecs = {
    ...item,
    videoCodec: 'avc',
    audioCodec: 'aac',
    variants: [
      variant('small', 1_000_000, { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' })
    ]
  }
  const onlyMp4 = (meta) => meta.mimeType === 'video/mp4'
  const filtered = listVideoRenditionsForPlayback(withCodecs, onlyMp4)
  assert.deepEqual(filtered.map((entry) => entry.preset), ['high'])
  assert.equal(chooseVideoRendition({
    item: withCodecs,
    preference: 'auto',
    network: { type: 'cellular', downlink: 100 },
    canPlay: onlyMp4
  }).preset, 'high')

  const onlyWebm = (meta) => meta.mimeType === 'video/webm'
  const webmOnly = listVideoRenditionsForPlayback(withCodecs, onlyWebm)
  assert.equal(webmOnly.length, 1)
  assert.equal(webmOnly[0].primary, false)
  assert.equal(webmOnly[0].preset, 'small')
  assert.equal(chooseVideoRendition({
    item: withCodecs,
    preference: 'auto',
    network: { type: 'wifi', downlink: 100 },
    canPlay: onlyWebm
  }).preset, 'small')

  const noPlayable = listVideoRenditionsForPlayback(withCodecs, () => false)
  assert.equal(noPlayable.length, 1)
  assert.equal(noPlayable[0].primary, true)
})
