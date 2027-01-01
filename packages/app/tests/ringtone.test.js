import assert from 'node:assert/strict'
import { copyFile, mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  BUILTIN_RINGTONE_SOUNDS,
  RINGBACK_ASSET_PATH,
  RINGTONE_DEFAULT,
  RINGTONE_SYSTEM,
  availableRingtoneSounds,
  defaultRingtoneForPlatform,
  detectCallPlatform,
  fallbackRingtoneSound,
  normalizeRingtoneSound,
  playWebRingback,
  playWebRingtone,
  ringtoneAssetPath,
  ringtoneOptionLabelKey,
  stopWebRingtone
} from '../src/lib/calls/ringtone.js'
import { androidSoundFileName, syncSoundAssets } from '../scripts/sync-sound-assets.mjs'

test('ringtone platform detection and defaults', () => {
  assert.equal(detectCallPlatform({}), 'web')
  assert.equal(detectCallPlatform({ Capacitor: { getPlatform: () => 'android' } }), 'android')
  assert.equal(detectCallPlatform({ Capacitor: { getPlatform: () => 'ios' } }), 'ios')
  assert.equal(defaultRingtoneForPlatform('android'), RINGTONE_DEFAULT)
  assert.equal(defaultRingtoneForPlatform('ios'), RINGTONE_DEFAULT)
  assert.equal(defaultRingtoneForPlatform('web'), RINGTONE_DEFAULT)
})

test('ringtone options and normalization follow platform capabilities', () => {
  assert.deepEqual(BUILTIN_RINGTONE_SOUNDS, [RINGTONE_DEFAULT])
  assert.deepEqual(availableRingtoneSounds('android'), [
    RINGTONE_SYSTEM,
    ...BUILTIN_RINGTONE_SOUNDS
  ])
  assert.deepEqual(availableRingtoneSounds('ios'), [...BUILTIN_RINGTONE_SOUNDS])
  assert.deepEqual(availableRingtoneSounds('web'), [...BUILTIN_RINGTONE_SOUNDS])

  assert.equal(normalizeRingtoneSound(undefined, 'android'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound(undefined, 'ios'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('default', 'android'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('soft-pulse', 'android'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('classic-bell', 'web'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('system', 'android'), RINGTONE_SYSTEM)
  assert.equal(normalizeRingtoneSound('system', 'ios'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('system', 'web'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('unknown', 'android'), RINGTONE_DEFAULT)
  assert.equal(normalizeRingtoneSound('', 'ios'), RINGTONE_DEFAULT)
  assert.equal(ringtoneOptionLabelKey('default'), 'settings.ringtoneDefault')
  assert.equal(ringtoneOptionLabelKey('system'), 'settings.ringtoneSystemDefault')
})

test('ringtone assets resolve to the bundled WAV default', () => {
  assert.equal(ringtoneAssetPath('default'), '/sounds/ringtone-default.wav')
  assert.equal(ringtoneAssetPath('system'), '/sounds/ringtone-default.wav')
  assert.equal(ringtoneAssetPath('unknown'), '/sounds/ringtone-default.wav')
  assert.equal(fallbackRingtoneSound('system'), 'default')
  assert.equal(fallbackRingtoneSound('default'), 'default')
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
  const loop = playWebRingtone({ sound: 'default', loop: true, AudioCtor: FakeAudio })
  assert.equal(loop.src, '/sounds/ringtone-default.wav')
  assert.equal(loop.loop, true)
  assert.equal(loop.paused, false)
  stopWebRingtone(loop)
  assert.equal(loop.paused, true)
  assert.equal(loop.currentTime, 0)
  assert.equal(loop.removed, true)
  assert.equal(loop.loaded, true)

  const once = playWebRingtone({ sound: 'default', loop: false, AudioCtor: FakeAudio })
  assert.equal(once.loop, false)
  assert.equal(playWebRingtone({ sound: 'default', AudioCtor: null }), null)

  const ringback = playWebRingback({ loop: true, AudioCtor: FakeAudio })
  assert.equal(ringback.src, RINGBACK_ASSET_PATH)
  assert.equal(ringback.loop, true)
  assert.equal(ringback.paused, false)
  stopWebRingtone(ringback)
  assert.equal(ringback.paused, true)
})

test('canonical WAV assets are present and valid', async () => {
  const files = ['notification-message.wav', 'notification-mention.wav', 'ringtone-default.wav', 'ringtone-ringback.wav']
  for (const name of files) {
    const bytes = await readFile(new URL(`../public/sounds/${name}`, import.meta.url))
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF', `${name} is a RIFF file`)
    assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WAVE', `${name} is a WAVE file`)
    assert.ok(bytes.length > 44, `${name} has audio content`)
  }
})

test('sound sync script generates native copies once and cleans stale files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atoll-sound-sync-'))
  try {
    const sourceDir = join(root, 'packages', 'app', 'public', 'sounds')
    await mkdir(sourceDir, { recursive: true })
    for (const name of ['notification-message.wav', 'notification-mention.wav', 'ringtone-default.wav', 'ringtone-ringback.wav']) {
      await copyFile(new URL(`../public/sounds/${name}`, import.meta.url), join(sourceDir, name))
    }
    const androidDir = join(root, 'packages', 'capacitor-call-ui', 'android', 'src', 'main', 'res', 'raw')
    const iosDir = join(root, 'packages', 'capacitor-call-ui', 'ios', 'Sources', 'CallUIPlugin', 'Resources')
    mkdirSync(androidDir, { recursive: true })
    mkdirSync(iosDir, { recursive: true })
    writeFileSync(join(androidDir, 'atoll_ringtone_stale.wav'), 'stale')
    writeFileSync(join(iosDir, 'ringtone-old.m4a'), 'stale')
    writeFileSync(join(iosDir, 'unrelated.txt'), 'keep')

    const result = syncSoundAssets({ repoRoot: root, sourceDir, quiet: true })
    assert.deepEqual(result.files, [
      'notification-mention.wav',
      'notification-message.wav',
      'ringtone-default.wav',
      'ringtone-ringback.wav'
    ])
    assert.equal(androidSoundFileName('notification-message.wav'), 'atoll_notification_message.wav')
    assert.equal(existsSync(join(androidDir, 'atoll_ringtone_stale.wav')), false)
    assert.equal(existsSync(join(iosDir, 'ringtone-old.m4a')), false)
    assert.equal(existsSync(join(iosDir, 'unrelated.txt')), true)
    for (const name of result.files) {
      const source = await readFile(join(sourceDir, name))
      assert.deepEqual(await readFile(join(androidDir, androidSoundFileName(name))), source)
      assert.deepEqual(await readFile(join(iosDir, name)), source)
    }
    writeFileSync(join(sourceDir, 'notification-bad.wav'), 'not a wav')
    assert.throws(() => syncSoundAssets({ repoRoot: root, sourceDir, quiet: true }), /not a WAV file/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('playWebRingtone aborts an in-progress web ringtone when its signal aborts', () => {
  class FakeAudio {
    constructor(src) { this.src = src; this.paused = true; this.removed = false; this.loaded = 0; this.listeners = new Map() }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute(name) { if (name === 'src') this.removed = true }
    load() { this.loaded += 1 }
    addEventListener(event, cb) { this.listeners.set(event, cb) }
  }
  const controller = new AbortController()
  const audio = playWebRingtone({ sound: 'default', loop: true, AudioCtor: FakeAudio, signal: controller.signal })
  assert.equal(audio?.paused, false)
  controller.abort()
  assert.equal(audio?.paused, true)
  assert.equal(audio?.removed, true)
  assert.ok(audio?.loaded >= 1)
  const aborted = new AbortController()
  aborted.abort()
  assert.equal(playWebRingtone({ sound: 'default', AudioCtor: FakeAudio, signal: aborted.signal }), null)
})
