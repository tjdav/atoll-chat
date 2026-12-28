import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const appPackage = JSON.parse(read('../package.json'))
const rootPackage = JSON.parse(read('../../../package.json'))

test('app lint uses coralite check without coralite-scripts', () => {
  assert.equal(appPackage.scripts.lint, 'coralite check')
  assert.equal(appPackage.scripts.check, 'coralite check')
  assert.ok(!appPackage.devDependencies['coralite-scripts'])
  assert.equal(rootPackage.scripts.lint, 'pnpm -r --if-present lint')
})

test('build workflows are reusable and run from packages/app', () => {
  for (const name of ['build-web.yml', 'build-native.yml']) {
    const source = read(`../../../.github/workflows/${name}`)
    assert.match(source, /workflow_call:/, name)
    assert.match(source, /working-directory: packages\/app/, name)
  }
  const ci = read('../../../.github/workflows/ci.yml')
  assert.match(ci, /build-web\.yml/)
  assert.match(ci, /build-native\.yml/)
})

test('CSP allows blobs, https images, selected servers and the configured S3 origin', () => {
  const config = read('../coralite.config.js')
  for (const directive of ['media-src', 'worker-src', 'img-src', 'connect-src']) {
    assert.match(config, new RegExp(`'${directive}'`), directive)
  }
  assert.match(config, /blob:/)
  assert.match(config, /https:/)
  assert.match(config, /S3_ORIGIN/)
  const connectStart = config.indexOf("'connect-src'")
  const connectSrc = config.slice(connectStart, config.indexOf('process.env.APP_ENV', connectStart))
  assert.match(connectSrc, /'blob:'/, 'audio transcription reads attachment blob URLs')
  assert.match(connectSrc, /'https:'/, 'native servers use arbitrary https origins')
  assert.match(connectSrc, /'wss:'/, 'native realtime sockets use arbitrary wss origins')
  // A development build may talk to a local server or Sockudo on another port;
  // in production the web socket is same-origin (/realtime) and covered by 'self'.
  assert.match(config, /http:\/\/localhost:\*/)
  assert.match(config, /http:\/\/127\.0\.0\.1:\*/)
  assert.match(config, /ws:\/\/localhost:\*/)
  assert.match(config, /APP_ENV === 'production'/)
})
