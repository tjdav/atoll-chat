import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import {
  BUILTIN_RINGTONE_SOUNDS,
  RINGTONE_SYSTEM,
  availableRingtoneSounds,
  defaultRingtoneForPlatform,
  detectCallPlatform,
  fallbackRingtoneSound,
  normalizeRingtoneSound,
  playWebRingtone,
  ringtoneAssetPath,
  ringtoneOptionLabelKey,
  stopWebRingtone
} from '../src/lib/calls/ringtone.js'

test('ringtone platform detection and defaults', () => {
  assert.equal(detectCallPlatform({}), 'web')
  assert.equal(detectCallPlatform({ Capacitor: { getPlatform: () => 'android' } }), 'android')
  assert.equal(detectCallPlatform({ Capacitor: { getPlatform: () => 'ios' } }), 'ios')
  assert.equal(defaultRingtoneForPlatform('android'), RINGTONE_SYSTEM)
  assert.equal(defaultRingtoneForPlatform('ios'), 'atoll-chime')
  assert.equal(defaultRingtoneForPlatform('web'), 'atoll-chime')
})

test('ringtone options and normalization follow platform capabilities', () => {
  assert.deepEqual(availableRingtoneSounds('android'), [
    RINGTONE_SYSTEM,
    ...BUILTIN_RINGTONE_SOUNDS
  ])
  assert.deepEqual(availableRingtoneSounds('ios'), [...BUILTIN_RINGTONE_SOUNDS])
  assert.deepEqual(availableRingtoneSounds('web'), [...BUILTIN_RINGTONE_SOUNDS])

  assert.equal(normalizeRingtoneSound(undefined, 'android'), RINGTONE_SYSTEM)
  assert.equal(normalizeRingtoneSound(undefined, 'ios'), 'atoll-chime')
  assert.equal(normalizeRingtoneSound('soft-pulse', 'android'), 'soft-pulse')
  assert.equal(normalizeRingtoneSound('classic-bell', 'web'), 'classic-bell')
  assert.equal(normalizeRingtoneSound('system', 'android'), RINGTONE_SYSTEM)
  assert.equal(normalizeRingtoneSound('system', 'ios'), 'atoll-chime')
  assert.equal(normalizeRingtoneSound('system', 'web'), 'atoll-chime')
  assert.equal(normalizeRingtoneSound('unknown', 'android'), RINGTONE_SYSTEM)
  assert.equal(normalizeRingtoneSound('', 'ios'), 'atoll-chime')
  assert.equal(ringtoneOptionLabelKey('soft-pulse'), 'settings.ringtoneSoftPulse')
  assert.equal(ringtoneOptionLabelKey('classic-bell'), 'settings.ringtoneClassicBell')
  assert.equal(ringtoneOptionLabelKey('system'), 'settings.ringtoneSystemDefault')
})

test('ringtone assets resolve and fall back to Atoll Chime', () => {
  assert.equal(ringtoneAssetPath('soft-pulse'), '/sounds/ringtone-soft-pulse.m4a')
  assert.equal(ringtoneAssetPath('classic-bell'), '/sounds/ringtone-classic-bell.m4a')
  assert.equal(ringtoneAssetPath('system'), '/sounds/ringtone-atoll-chime.m4a')
  assert.equal(fallbackRingtoneSound('system'), 'atoll-chime')
  assert.equal(fallbackRingtoneSound('soft-pulse'), 'soft-pulse')
})

test('web ringtone playback loops or plays once and cleans up', () => {
  const instances = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.preload = ''
      this.paused = true
      this.currentTime = 9
      this.removed = false
      this.loaded = false
      instances.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute(name) { if (name === 'src') this.removed = true }
    load() { this.loaded = true }
  }
  const loop = playWebRingtone('classic-bell', { loop: true, AudioCtor: FakeAudio })
  assert.equal(loop.src, '/sounds/ringtone-classic-bell.m4a')
  assert.equal(loop.loop, true)
  assert.equal(loop.paused, false)
  stopWebRingtone(loop)
  assert.equal(loop.paused, true)
  assert.equal(loop.currentTime, 0)
  assert.equal(loop.removed, true)
  assert.equal(loop.loaded, true)

  const once = playWebRingtone('soft-pulse', { loop: false, AudioCtor: FakeAudio })
  assert.equal(once.loop, false)
  assert.equal(playWebRingtone('soft-pulse', { AudioCtor: null }), null)
})

test('generated ringtone assets are present and identical across web, Android and iOS', async () => {
  const files = {
    'atoll-chime': [
      new URL('../public/sounds/ringtone-atoll-chime.m4a', import.meta.url),
      new URL('../../capacitor-call-ui/android/src/main/res/raw/atoll_ringtone_chime.m4a', import.meta.url),
      new URL('../../capacitor-call-ui/ios/Sources/CallUIPlugin/Resources/ringtone-atoll-chime.m4a', import.meta.url)
    ],
    'soft-pulse': [
      new URL('../public/sounds/ringtone-soft-pulse.m4a', import.meta.url),
      new URL('../../capacitor-call-ui/android/src/main/res/raw/atoll_ringtone_soft_pulse.m4a', import.meta.url),
      new URL('../../capacitor-call-ui/ios/Sources/CallUIPlugin/Resources/ringtone-soft-pulse.m4a', import.meta.url)
    ],
    'classic-bell': [
      new URL('../public/sounds/ringtone-classic-bell.m4a', import.meta.url),
      new URL('../../capacitor-call-ui/android/src/main/res/raw/atoll_ringtone_classic_bell.m4a', import.meta.url),
      new URL('../../capacitor-call-ui/ios/Sources/CallUIPlugin/Resources/ringtone-classic-bell.m4a', import.meta.url)
    ]
  }
  for (const [sound, urls] of Object.entries(files)) {
    const copies = await Promise.all(urls.map((url) => readFile(url)))
    assert.equal(copies[0].subarray(4, 8).toString('utf8'), 'ftyp', `${sound} is an M4A container`)
    assert.ok(copies[0].length > 1024, `${sound} has audio content`)
    assert.ok(copies[0].equals(copies[1]), `${sound} Android copy matches web`)
    assert.ok(copies[0].equals(copies[2]), `${sound} iOS copy matches web`)
  }
})
