import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { buildNumber, bumpVersion } from '../../../.github/scripts/version-bump.mjs'

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'atoll-release-'))
  const write = (file, content) => {
    const path = join(root, file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, content)
  }
  write('packages/app/package.json', JSON.stringify({ name: '@atoll/app', version: '0.0.0' }, null, 2) + '\n')
  write('packages/app/src-tauri/tauri.conf.json', JSON.stringify({ version: '0.0.0', productName: 'Atoll' }, null, 2) + '\n')
  write('packages/app/src-tauri/Cargo.toml', '[package]\nname = "atoll"\nversion = "0.0.0"\n\n[dependencies]\nserde = { version = "1" }\n')
  write('packages/app/android/app/build.gradle', 'defaultConfig {\n    versionCode 1\n    versionName "1.0"\n}\n')
  write('packages/app/ios/App/App.xcodeproj/project.pbxproj', 'MARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;\nMARKETING_VERSION = 1.0;\n')
  return root
}

test('buildNumber is monotonic across releases', () => {
  assert.equal(buildNumber('1.0.0'), 10000)
  assert.equal(buildNumber('1.2.3'), 10203)
  assert.ok(buildNumber('2.0.0') > buildNumber('1.99.99'))
})

test('bumpVersion updates every manifest', () => {
  const root = fixture()
  const changes = bumpVersion('1.2.3', { root })
  assert.equal(changes.length, 5)
  assert.ok(changes.every((change) => change.to === '1.2.3'))

  // A second pass in check mode verifies without throwing.
  assert.doesNotThrow(() => bumpVersion('1.2.3', { root, check: true }))
  assert.throws(() => bumpVersion('1.2.4', { root, check: true }), /!= 1\.2\.4/)
})

test('bumpVersion dry runs do not write', () => {
  const root = fixture()
  bumpVersion('9.9.9', { root, dryRun: true })
  assert.throws(() => bumpVersion('9.9.9', { root, check: true }), /!= 9\.9\.9/)
})

test('bumpVersion rejects malformed versions', () => {
  assert.throws(() => bumpVersion('1.2', { root: fixture() }), /Expected X.Y.Z/)
})
