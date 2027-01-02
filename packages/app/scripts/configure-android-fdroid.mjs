#!/usr/bin/env node
/**
 * Applies the Android build changes that must survive `cap sync`:
 * - removes the Google Services Gradle plugin (Android push is UnifiedPush only);
 * - resolves the UnifiedPush connector's Tink dependency to tink-android so it
 *   does not collide with the protobuf-javalite used by LiveKit.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const androidDir = join(scriptDir, '..', 'android')

export function configureAndroidFdroid(rootDir = androidDir) {
  const rootGradlePath = join(rootDir, 'build.gradle')
  const appGradlePath = join(rootDir, 'app', 'build.gradle')
  if (!existsSync(rootGradlePath) || !existsSync(appGradlePath)) return false

  let rootGradle = readFileSync(rootGradlePath, 'utf8')
  rootGradle = rootGradle.replace(/\n\s*classpath ['"]com\.google\.gms:google-services:[^'"]+['"]\n/g, '\n')
  if (!rootGradle.includes("tink-android")) {
    const marker = 'allprojects {\n'
    const block = `allprojects {
    configurations.configureEach {
        resolutionStrategy {
            force 'com.google.crypto.tink:tink-android:1.24.0'
            dependencySubstitution {
                substitute module('com.google.crypto.tink:tink') using module('com.google.crypto.tink:tink-android:1.24.0')
            }
        }
    }
`
    if (!rootGradle.includes(marker)) throw new Error('android/build.gradle is missing allprojects block')
    rootGradle = rootGradle.replace(marker, block)
  }
  writeFileSync(rootGradlePath, rootGradle)

  let appGradle = readFileSync(appGradlePath, 'utf8')
  appGradle = appGradle.replace(/\napply plugin: ['"]com\.google\.gms\.google-services['"]\n/g, '\n')
  appGradle = appGradle.replace(/\ntry \{\n\s*def servicesJSON = file\('google-services\.json'\)[\s\S]*?\n\} catch\(Exception e\) \{[\s\S]*?\n\}\n?/g, '\n')
  if (!appGradle.includes('google/protobuf/field_mask.proto')) {
    appGradle = appGradle.replace(/\nandroid \{\n/, `\nandroid {\n    packaging {\n        resources {\n            excludes += ['google/protobuf/field_mask.proto']\n        }\n    }\n`)
  }
  const versionName = process.env.APP_VERSION_NAME || process.env.VERSION_NAME
  const versionCode = process.env.APP_VERSION_CODE || process.env.VERSION_CODE
  if (versionName) {
    appGradle = appGradle.replace(/versionName ["'][^"']*["']/, `versionName "${versionName.replace(/"/g, '')}"`)
  }
  if (versionCode) {
    appGradle = appGradle.replace(/versionCode \d+/, `versionCode ${Number(versionCode)}`)
  }
  writeFileSync(appGradlePath, appGradle)
  return true
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const configured = configureAndroidFdroid()
  console.log(configured
    ? 'Configured Android build for UnifiedPush (Google Services removed)'
    : 'Android project not generated; skipped UnifiedPush build configuration')
}
