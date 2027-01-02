import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { verifyMirror } from '../../../tools/gigaedge-source-mirror/verify-mirror.mjs'
import { sourceDirFromEnv } from '../scripts/build-gigaedge-from-source.mjs'

function fixture({ manifest = {}, skip = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gigaedge-mirror-test-'))
  const files = {
    'LICENSE.txt': 'MIT License\n',
    'android/settings.gradle.kts': 'rootProject.name = "gigaedge-enhance-android-sdk"\n',
    'android/sdk/CMakeLists.txt': 'project(gigaedge)\n',
    'web/packages/web-sdk/package.json': '{"name":"@gigaedge/enhance-web-sdk"}\n',
    'web/packages/web-sdk/wasm/CMakeLists.txt': 'project(gigaedge-wasm)\n',
    'vendor-sources/rnnoise/src/rnnoise_data.c': 'const float weights[] = { 0 };\n',
    'web/node_modules/.keep': ''
  }
  for (const [relative, content] of Object.entries(files)) {
    if (skip.includes(relative)) continue
    const path = join(root, relative)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, content)
  }
  writeFileSync(join(root, 'mirror-manifest.json'), `${JSON.stringify({
    schemaVersion: 1,
    upstream: { tag: 'v1.0.0', commit: 'd55d693be6c73df4804f296687e4e4bbb5783938' },
    dependencies: [{ name: 'rnnoise', revision: '70f1d256acd4b34a572f999a05c87bf00b67730d' }],
    ...manifest
  }, null, 2)}\n`)
  return root
}

test('GigaEdge source mirror verifier accepts a self-contained snapshot', () => {
  const root = fixture()
  try {
    const result = verifyMirror(root)
    assert.equal(result.ok, true, result.errors.join('\n'))
    assert.ok(result.files >= 7)
    assert.equal(result.manifest.upstream.tag, 'v1.0.0')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('GigaEdge source mirror verifier rejects LFS pointers and symlinks', () => {
  const root = fixture({ skip: ['vendor-sources/rnnoise/src/rnnoise_data.c'] })
  try {
    const lfsPath = join(root, 'models/quality48.enhance')
    mkdirSync(join(lfsPath, '..'), { recursive: true })
    writeFileSync(lfsPath, 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n')
    mkdirSync(join(root, 'vendor-sources/rnnoise/src'), { recursive: true })
    writeFileSync(join(root, 'vendor-sources/rnnoise/src/rnnoise_data.c'), 'weights\n')
    symlinkSync('LICENSE.txt', join(root, 'linked-license'))
    const result = verifyMirror(root)
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => /Git LFS pointer/.test(error)))
    assert.ok(result.errors.some((error) => /symlinks are not allowed/.test(error)))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F-Droid source builds require a verified mirror and reject incomplete snapshots', () => {
  const root = fixture()
  const bad = fixture({ skip: ['web/packages/web-sdk/package.json'] })
  try {
    assert.equal(sourceDirFromEnv({ GIGAEDGE_SOURCE_DIR: root, FDROID_BUILD: '1' }), root)
    assert.throws(
      () => sourceDirFromEnv({ GIGAEDGE_SOURCE_DIR: bad, FDROID_BUILD: '1' }),
      /source mirror verification failed/
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(bad, { recursive: true, force: true })
  }
})
