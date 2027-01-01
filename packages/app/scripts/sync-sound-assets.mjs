#!/usr/bin/env node
/**
 * Copies the single canonical WAV sound set from packages/app/public/sounds
 * into the Android raw resources and iOS CallUI resource bundle.
 *
 * The native copies are generated and gitignored: the web files are the only
 * committed source of truth. Android needs lowercase underscore resource names,
 * while iOS and the web use the same dashed filenames.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(scriptDir, '..')
export const defaultRepoRoot = path.resolve(appDir, '..', '..')
export const defaultSourceDir = path.join(appDir, 'public', 'sounds')
export const REQUIRED_SOUNDS = Object.freeze([
  'notification-message.wav',
  'notification-mention.wav',
  'ringtone-default.wav',
  'ringtone-ringback.wav'
])

const SOUND_FILE = /^(notification|ringtone)-[a-z0-9]+(?:-[a-z0-9]+)*\.wav$/
const GENERATED_FILE = /^(atoll_)?(notification|ringtone)[-_][a-z0-9_-]+\.(wav|m4a)$/

export function androidSoundFileName(name) {
  return `atoll_${name.replace(/\.wav$/i, '').replace(/-/g, '_')}.wav`
}

function assertWav(filePath) {
  const header = fs.readFileSync(filePath).subarray(0, 12)
  if (header.length < 12 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Sound asset is not a WAV file: ${filePath}`)
  }
}

function cleanGenerated(directory) {
  if (!fs.existsSync(directory)) return
  for (const name of fs.readdirSync(directory)) {
    if (GENERATED_FILE.test(name)) fs.rmSync(path.join(directory, name), { force: true })
  }
}

export function syncSoundAssets({
  repoRoot = defaultRepoRoot,
  sourceDir = defaultSourceDir,
  required = REQUIRED_SOUNDS,
  quiet = false
} = {}) {
  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new Error(`Sound source directory not found: ${sourceDir}`)
  }
  const names = fs.readdirSync(sourceDir)
    .filter((name) => SOUND_FILE.test(name))
    .sort()
  for (const requiredName of required) {
    if (!names.includes(requiredName)) {
      throw new Error(`Missing required sound asset: ${path.join(sourceDir, requiredName)}`)
    }
  }
  for (const name of names) {
    assertWav(path.join(sourceDir, name))
  }

  const androidDir = path.join(repoRoot, 'packages', 'capacitor-call-ui', 'android', 'src', 'main', 'res', 'raw')
  const iosDir = path.join(repoRoot, 'packages', 'capacitor-call-ui', 'ios', 'Sources', 'CallUIPlugin', 'Resources')
  for (const directory of [androidDir, iosDir]) {
    fs.mkdirSync(directory, { recursive: true })
    cleanGenerated(directory)
  }

  for (const name of names) {
    const source = path.join(sourceDir, name)
    fs.copyFileSync(source, path.join(androidDir, androidSoundFileName(name)))
    fs.copyFileSync(source, path.join(iosDir, name))
  }
  if (!quiet) {
    console.log(`Synced ${names.length} sound asset(s) to Android raw and iOS CallUI resources`)
  }
  return { files: names, androidDir, iosDir }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncSoundAssets()
}
