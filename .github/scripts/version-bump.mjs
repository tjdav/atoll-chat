#!/usr/bin/env node
/**
 * Version bumping across every platform manifest (V2-61).
 *
 * Usage:
 *   node .github/scripts/version-bump.mjs <X.Y.Z> [--dry-run]
 *   node .github/scripts/version-bump.mjs <X.Y.Z> --check   (verify the tag matches)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const SEMVER = /^\d+\.\d+\.\d+$/

/** Android/iOS build number: MAJOR*10000 + MINOR*100 + PATCH. */
export function buildNumber(version) {
  const [major, minor, patch] = version.split('.').map(Number)
  return major * 10000 + minor * 100 + patch
}

const replaceOnce = (text, pattern, replacement, label) => {
  if (!pattern.test(text)) throw new Error(`Could not find ${label}`)
  return text.replace(pattern, replacement)
}

/** Pure text transforms: each returns the updated file content. */
export const TRANSFORMS = Object.freeze({
  'packages/app/package.json': {
    update: (text, version) => {
      const pkg = JSON.parse(text)
      pkg.version = version
      return `${JSON.stringify(pkg, null, 2)}\n`
    },
    current: (text) => JSON.parse(text).version
  },
  'packages/app/src-tauri/tauri.conf.json': {
    update: (text, version) => {
      const conf = JSON.parse(text)
      conf.version = version
      return `${JSON.stringify(conf, null, 2)}\n`
    },
    current: (text) => JSON.parse(text).version
  },
  'packages/app/src-tauri/Cargo.toml': {
    update: (text, version) => {
      const lines = text.split('\n')
      const start = lines.findIndex((line) => line.trim() === '[package]')
      if (start < 0) throw new Error('Could not find [package] in Cargo.toml')
      for (let index = start + 1; index < lines.length; index += 1) {
        if (/^version = "/.test(lines[index])) {
          lines[index] = `version = "${version}"`
          return lines.join('\n')
        }
      }
      throw new Error('Could not find the package version in Cargo.toml')
    },
    current: (text) => text.match(/\[package\][^[]*?^version = "([^"]+)"/m)?.[1]
  },
  'packages/app/android/app/build.gradle': {
    update: (text, version) => {
      let next = replaceOnce(text, /versionCode \d+/, `versionCode ${buildNumber(version)}`, 'versionCode')
      next = replaceOnce(next, /versionName "[^"]*"/, `versionName "${version}"`, 'versionName')
      return next
    },
    current: (text) => text.match(/versionName "([^"]+)"/)?.[1]
  },
  'packages/app/ios/App/App.xcodeproj/project.pbxproj': {
    update: (text, version) =>
      text
        .replaceAll(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`)
        .replaceAll(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${buildNumber(version)};`),
    current: (text) => text.match(/MARKETING_VERSION = ([^;]+);/)?.[1]
  }
})

/**
 * @param {string} version
 * @param {{ root?: string, dryRun?: boolean, check?: boolean }} [options]
 * @returns {Array<{ file: string, from: string | undefined, to: string }>}
 */
export function bumpVersion(version, options = {}) {
  const { root = process.cwd(), dryRun = false, check = false } = options
  if (!SEMVER.test(String(version))) throw new Error(`Invalid version '${version}'. Expected X.Y.Z`)

  const changes = []
  for (const [file, transform] of Object.entries(TRANSFORMS)) {
    const path = join(resolve(root), file)
    const text = readFileSync(path, 'utf8')
    const from = transform.current(text)
    changes.push({ file, from, to: version })
    if (check) continue
    const next = transform.update(text, version)
    if (!dryRun && next !== text) writeFileSync(path, next)
  }

  if (check) {
    const mismatched = changes.filter((change) => change.from !== version)
    if (mismatched.length) {
      throw new Error(mismatched.map((c) => `${c.file}: ${c.from} != ${version}`).join('\n'))
    }
  }
  return changes
}

const isMain = process.argv[1] && import.meta.url === `file://${resolve(process.argv[1])}`
if (isMain) {
  const [, , version, ...flags] = process.argv
  if (!version) {
    console.error('Usage: version-bump.mjs <X.Y.Z> [--dry-run|--check]')
    process.exit(1)
  }
  const changes = bumpVersion(version, {
    dryRun: flags.includes('--dry-run'),
    check: flags.includes('--check')
  })
  for (const change of changes) console.log(`${change.file}: ${change.from} -> ${change.to}`)
  console.log(flags.includes('--check') ? `Versions match ${version}` : `Version bumped to ${version}`)
}
