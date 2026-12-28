#!/usr/bin/env node
/**
 * Generates the bundled built-in ringtone loops.
 *
 * Writes one short mono AAC/M4A file per tone into the web public directory,
 * the Android CallUI raw resources and the iOS CallUI resource bundle so all
 * platforms play the exact same sounds. The tones are synthesized here (no
 * external recordings) and encoded with ffmpeg; re-running is deterministic.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const SAMPLE_RATE = 44100
const DURATION_SEC = 6

const RINGTONES = [
  {
    sound: 'atoll-chime',
    android: 'atoll_ringtone_chime',
    synth: atollChime
  },
  {
    sound: 'soft-pulse',
    android: 'atoll_ringtone_soft_pulse',
    synth: softPulse
  },
  {
    sound: 'classic-bell',
    android: 'atoll_ringtone_classic_bell',
    synth: classicBell
  }
]

/** A decaying harmonic note added into the output buffer. */
function addNote (buffer, startSec, freq, { amp = 0.3, decay = 4, partials = [1], attack = 0.006, hold = 0 } = {}) {
  const start = Math.floor(startSec * SAMPLE_RATE)
  const end = Math.min(buffer.length, start + Math.floor((hold + Math.log(1000 / decay) / decay + 0.2) * SAMPLE_RATE) + SAMPLE_RATE * 2)
  for (let i = start; i < end; i += 1) {
    const t = (i - start) / SAMPLE_RATE
    let envelope = t < attack ? t / attack : Math.exp(-decay * (t - attack))
    // Keep the final ~5 ms at zero so each loop joins without a click.
    const remaining = (end - i) / SAMPLE_RATE
    if (remaining < 0.02) envelope *= remaining / 0.02
    let sample = 0
    for (let p = 0; p < partials.length; p += 1) {
      const ratio = partials[p]
      sample += Math.sin(2 * Math.PI * freq * ratio * t + p * 0.7) * (1 / (p + 1.6))
    }
    buffer[i] += sample * envelope * amp
  }
}

function atollChime () {
  const buffer = new Float64Array(SAMPLE_RATE * DURATION_SEC)
  for (const cycle of [0, 3.0]) {
    addNote(buffer, cycle, 659.25, { amp: 0.36, decay: 2.8, partials: [1, 2, 3.01] })
    addNote(buffer, cycle + 0.34, 987.77, { amp: 0.28, decay: 2.4, partials: [1, 2.02] })
  }
  return buffer
}

function softPulse () {
  const buffer = new Float64Array(SAMPLE_RATE * DURATION_SEC)
  for (let cycle = 0; cycle < DURATION_SEC; cycle += 1.5) {
    addNote(buffer, cycle, 440, { amp: 0.26, decay: 3.6, partials: [1, 2] })
    addNote(buffer, cycle, 220, { amp: 0.12, decay: 3.2, partials: [1] })
  }
  return buffer
}

function classicBell () {
  const buffer = new Float64Array(SAMPLE_RATE * DURATION_SEC)
  for (const cycle of [0, 3.0]) {
    for (const offset of [0, 0.42]) {
      addNote(buffer, cycle + offset, 1046.5, {
        amp: 0.3,
        decay: 3.4,
        partials: [1, 2.01, 2.97, 4.08]
      })
      addNote(buffer, cycle + offset, 523.25, { amp: 0.1, decay: 3.2, partials: [1, 2] })
    }
  }
  return buffer
}

function encodeWav (samples) {
  let peak = 0
  for (const value of samples) peak = Math.max(peak, Math.abs(value))
  const scale = peak > 0.85 ? 0.85 / peak : 1
  const dataSize = samples.length * 2
  const wav = Buffer.alloc(44 + dataSize)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + dataSize, 4)
  wav.write('WAVE', 8)
  wav.write('fmt ', 12)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(SAMPLE_RATE, 24)
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i] * scale))
    wav.writeInt16LE(Math.round(value * 32767), 44 + i * 2)
  }
  return wav
}

const tempDir = mkdtempSync(join(tmpdir(), 'atoll-ringtone-'))
try {
  for (const { sound, android, synth } of RINGTONES) {
    const wavPath = join(tempDir, `${sound}.wav`)
    writeFileSync(wavPath, encodeWav(synth()))
    const targets = [
      join(repoRoot, 'packages/app/public/sounds', `ringtone-${sound}.m4a`),
      join(repoRoot, 'packages/capacitor-call-ui/android/src/main/res/raw', `${android}.m4a`),
      join(repoRoot, 'packages/capacitor-call-ui/ios/Sources/CallUIPlugin/Resources', `ringtone-${sound}.m4a`)
    ]
    for (const target of targets) {
      mkdirSync(dirname(target), { recursive: true })
      execFileSync('ffmpeg', [
        '-y',
        '-loglevel', 'error',
        '-i', wavPath,
        '-c:a', 'aac',
        '-b:a', '64k',
        '-map_metadata', '-1',
        '-fflags', '+bitexact',
        '-flags:a', '+bitexact',
        '-movflags', '+faststart',
        '-vn',
        target
      ])
      console.log(`wrote ${target.replace(`${repoRoot}/`, '')}`)
    }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}
