import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  VIDEO_OUTPUT_PROFILES,
  createVideoPlaybackChecker,
  isRetainedOriginalVideo,
  isUniversalVideoProfile,
  videoPlaybackMimeTypes
} from '../src/lib/media/video-codec-profiles.js'

test('video output profile allowlist is ordered and universal-first', () => {
  assert.deepEqual(VIDEO_OUTPUT_PROFILES.map((profile) => profile.id), [
    'mp4-h264-aac',
    'webm-vp9-opus',
    'webm-vp8-opus'
  ])
  assert.equal(isUniversalVideoProfile(VIDEO_OUTPUT_PROFILES[0]), true)
  assert.equal(isUniversalVideoProfile(VIDEO_OUTPUT_PROFILES[1]), false)
})

test('playback MIME types include codec candidates and fall back to container MIME for legacy metadata', () => {
  assert.deepEqual(videoPlaybackMimeTypes({ mimeType: 'video/mp4' }), ['video/mp4'])
  const mp4 = videoPlaybackMimeTypes({ mimeType: 'video/mp4', videoCodec: 'avc', audioCodec: 'aac' })
  assert.ok(mp4.some((type) => /^video\/mp4; codecs="avc1\.[0-9A-Fa-f]{6}, mp4a\.40\.2"$/.test(type)))
  const webm = videoPlaybackMimeTypes({ mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' })
  assert.ok(webm.some((type) => /^video\/webm; codecs="(?:vp9|vp09\.00\.10\.08), opus"$/.test(type)))
  const videoOnly = videoPlaybackMimeTypes({ mimeType: 'video/mp4', videoCodec: 'avc' })
  assert.ok(videoOnly.some((type) => /^video\/mp4; codecs="avc1\./.test(type)))
})

test('playback checker requires explicit support and handles missing capability APIs conservatively', () => {
  const probe = createVideoPlaybackChecker({
    document: {
      createElement: () => ({
        canPlayType: (type) => (type.includes('video/mp4') ? 'probably' : '')
      })
    }
  })
  assert.equal(probe.available, true)
  const h264 = { mimeType: 'video/mp4', videoCodec: 'avc', audioCodec: 'aac' }
  const vp9 = { mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' }
  assert.equal(probe.canPlay(h264), true)
  assert.equal(probe.canPlay(vp9), false)
  assert.equal(probe.canPlay(vp9, { primary: true }), false)

  const unavailable = createVideoPlaybackChecker({})
  assert.equal(unavailable.available, false)
  assert.equal(unavailable.canPlay(h264), false)
  assert.equal(unavailable.canPlay(h264, { primary: true }), true)
  assert.equal(unavailable.canPlay(vp9), false)
})

test('playback checker accepts MediaSource support when canPlayType is absent', () => {
  const probe = createVideoPlaybackChecker({
    MediaSource: {
      isTypeSupported: (type) => type.includes('video/webm')
    }
  })
  assert.equal(probe.canPlay({ mimeType: 'video/webm', videoCodec: 'vp8', audioCodec: 'opus' }), true)
  assert.equal(probe.canPlay({ mimeType: 'video/mp4', videoCodec: 'avc', audioCodec: 'aac' }), false)
})

test('retained original video detection requires codec metadata and no transcoded preset', () => {
  assert.equal(isRetainedOriginalVideo({ mimeType: 'video/mp4' }), false)
  assert.equal(isRetainedOriginalVideo({ mimeType: 'video/mp4', videoPreset: 'high', videoCodec: 'avc' }), false)
  assert.equal(isRetainedOriginalVideo({ mimeType: 'video/mp4', videoPreset: null, videoCodec: 'avc' }), true)
})
