import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const text = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('Capacitor wrapper targets the Coralite build output', () => {
  const config = read('../capacitor.config.json')
  assert.equal(config.webDir, 'dist')
  assert.equal(config.appName, 'Atoll Chat')
  assert.match(config.appId, /^[a-z]+(\.[a-z]+)+$/)
  assert.equal(config.server.androidScheme, 'https')
  assert.deepEqual(config.plugins.PushNotifications.presentationOptions, ['badge', 'sound', 'alert'])
})

test('Tauri wrapper targets the Coralite build output', () => {
  const config = read('../src-tauri/tauri.conf.json')
  assert.equal(config.build.frontendDist, '../dist')
  assert.equal(config.build.beforeBuildCommand, 'pnpm --dir .. build')
  assert.equal(config.app.withGlobalTauri, true)
  assert.equal(config.app.windows.length, 1)
  assert.ok(config.app.windows[0].minWidth <= 390)
  assert.deepEqual(config.plugins['deep-link'].desktop.schemes, ['atoll'])
})

test('Tauri CSP mirrors the Coralite web CSP', () => {
  const csp = read('../src-tauri/tauri.conf.json').app.security.csp
  for (const directive of ["default-src 'self'", "'wasm-unsafe-eval'", 'blob:', 'https:', 'wss:', 'localhost']) {
    assert.ok(csp.includes(directive), directive)
  }
})

test('Tauri crate declares the native plugins and pure core crate', () => {
  const cargo = text('../src-tauri/Cargo.toml')
  for (const dep of ['tauri-build = { version = "2"', 'tauri-plugin-opener = "2"',
    'tauri-plugin-dialog = "2"', 'tauri-plugin-deep-link = "2"',
    'tauri-plugin-single-instance', 'atoll-native-core = { path = "core" }']) {
    assert.ok(cargo.includes(dep), dep)
  }
  assert.ok(existsSync(new URL('../src-tauri/core/src/lib.rs', import.meta.url)))
})

test('Tauri capabilities grant the native plugin permissions', () => {
  const capability = read('../src-tauri/capabilities/default.json')
  assert.deepEqual(capability.windows, ['main'])
  for (const permission of ['core:default', 'core:event:default', 'opener:default', 'dialog:default', 'deep-link:default']) {
    assert.ok(capability.permissions.includes(permission), permission)
  }
})

test('Tauri icon set is generated from the tracked brand assets', () => {
  for (const icon of ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico', 'icon.icns']) {
    assert.ok(existsSync(new URL(`../src-tauri/icons/${icon}`, import.meta.url)), icon)
  }
})

test('app package declares native scripts and dependencies', () => {
  const pkg = read('../package.json')
  for (const script of ['tauri:dev', 'tauri:build', 'cap:sync', 'cap:add:android', 'cap:add:ios',
    'cap:sync:android', 'cap:sync:ios', 'capacitor:sync:after']) {
    assert.equal(typeof pkg.scripts[script], 'string', script)
  }
  for (const dependency of ['@capacitor/core', '@capacitor/app', '@capacitor/keyboard',
    '@capacitor/status-bar', '@capacitor/push-notifications', '@capacitor/preferences',
    '@atoll/capacitor-appearance', '@atoll/capacitor-safe-area']) {
    assert.ok(pkg.dependencies[dependency], dependency)
  }
  for (const dependency of ['@capacitor/cli', '@capacitor/android', '@capacitor/ios',
    '@tauri-apps/cli', '@trapezedev/configure']) {
    assert.ok(pkg.devDependencies[dependency], dependency)
  }
})

test('native shells redirect directory paths to the page index.html', () => {
  const html = text('../src/pages/index.html')
  assert.match(html, /<script src="\/native-redirect\.js"><\/script>/)
  const script = text('../public/native-redirect.js')
  assert.match(script, /location\.replace\(path \+ 'index\.html' \+ location\.search \+ location\.hash\)/)
  assert.match(script, /protocol === 'https:' && host === 'localhost'/)
})

test('iOS sync script keeps the native transcription deployment target at iOS 16.4', () => {
  const script = text('../scripts/configure-ios-notification-extension.mjs')
  assert.match(script, /IPHONEOS_DEPLOYMENT_TARGET', '16\.4'/)
  assert.match(script, /platform :ios, '16\.4'/)
})

test('iOS app entitlements enable APNs and sync supports environment selection', () => {
  const entitlements = text('../native/ios/App.entitlements')
  assert.match(entitlements, /<key>aps-environment<\/key>\s*<string>development<\/string>/)
  const script = text('../scripts/configure-ios-notification-extension.mjs')
  assert.match(script, /APS_ENVIRONMENT/)
  assert.match(script, /aps-environment/)
})

test('native sound resources are generated from the canonical WAV sound set', () => {
  const pkg = read('../package.json')
  assert.equal(pkg.scripts['sounds:sync'], 'node scripts/sync-sound-assets.mjs')
  assert.equal(pkg.scripts['capacitor:sync:before'], 'node scripts/sync-sound-assets.mjs && node scripts/sync-gigaedge-native.mjs')
  assert.doesNotMatch(pkg.scripts['capacitor:sync:after'], /configure-android-google-services\.mjs/)
  assert.match(pkg.scripts['capacitor:sync:after'], /configure-android-fdroid\.mjs/)
  const podspec = text('../../capacitor-call-ui/AtollCapacitorCallUI.podspec')
  assert.match(podspec, /Resources\/\*\.wav/)
})

test('Trapeze config wires the native call-media repositories and Android min SDK', () => {
  const trapeze = text('../trapeze.yml')
  assert.match(trapeze, /jitpack\.io/)
  assert.match(trapeze, /capacitor-call-audio\/android\/libs\/m2/)
  assert.match(trapeze, /minSdkVersion: 26/)
  const sync = text('../scripts/sync-gigaedge-native.mjs')
  assert.match(sync, /gigaedge-enhance-android-v/)
  assert.match(sync, /gigaedge-enhance-sdk/)
  assert.match(sync, /gigaedge-enhance-model-quality48/)
})

test('Android excludes the Firebase-backed PushNotifications plugin and uses UnifiedPush', () => {
  const config = read('../capacitor.config.json')
  assert.ok(Array.isArray(config.android.includePlugins))
  assert.ok(!config.android.includePlugins.includes('@capacitor/push-notifications'))
  assert.ok(config.android.includePlugins.includes('@atoll/capacitor-call-ui'))
  assert.ok(!existsSync(new URL('../scripts/configure-android-google-services.mjs', import.meta.url)))
  const callUiGradle = text('../../capacitor-call-ui/android/build.gradle')
  assert.match(callUiGradle, /org\.unifiedpush\.android:connector/)
  assert.doesNotMatch(callUiGradle, /firebase-messaging/)
  assert.doesNotMatch(callUiGradle, /capacitor-push-notifications/)
  const configure = text('../scripts/configure-android-fdroid.mjs')
  assert.match(configure, /google-services/)
  assert.match(configure, /tink-android/)
  assert.match(configure, /field_mask\.proto/)
})

test('Trapeze config no longer wires FCM channel metadata or activity intents', () => {
  const trapeze = text('../trapeze.yml')
  assert.doesNotMatch(trapeze, /com\.google\.firebase\.messaging\.default_notification_channel_id/)
  assert.doesNotMatch(trapeze, /FCM_PLUGIN_ACTIVITY/)
  const manifest = text('../../capacitor-call-ui/android/src/main/AndroidManifest.xml')
  assert.doesNotMatch(manifest, /com\.google\.firebase\.MESSAGING_EVENT/)
  assert.match(manifest, /org\.unifiedpush\.android\.connector\.PUSH_EVENT/)
  assert.match(manifest, /chat\.atoll\.callui\.UnifiedPushService/)
})

test('Trapeze config registers the atoll scheme and mobile icons', () => {
  const trapeze = text('../trapeze.yml')
  assert.match(trapeze, /custom_url_scheme/)
  assert.match(trapeze, /CFBundleURLSchemes/)
  assert.match(trapeze, /atoll/)
  assert.match(trapeze, /icon_1024\.png/)
  assert.match(trapeze, /AppIcon-512@2x\.png/)
  assert.match(trapeze, /ic_launcher\.png/)
  assert.match(trapeze, /native\/android\/styles\.xml/)
})

test('Android app theme is DayNight so WebView follows the system dark mode', () => {
  const styles = text('../native/android/styles.xml')
  assert.match(styles, /name="AppTheme" parent="Theme\.AppCompat\.DayNight\.DarkActionBar"/)
  assert.match(styles, /name="AppTheme\.NoActionBar" parent="Theme\.AppCompat\.DayNight\.NoActionBar"/)
  assert.match(styles, /name="postSplashScreenTheme">@style\/AppTheme\.NoActionBar/)
})

test('Appearance Capacitor plugin exposes the native system theme', () => {
  const pkg = read('../../capacitor-appearance/package.json')
  assert.equal(pkg.name, '@atoll/capacitor-appearance')
  assert.equal(pkg.capacitor.android.src, 'android')
  assert.equal(pkg.capacitor.ios.src, 'ios')
  const android = text('../../capacitor-appearance/android/src/main/java/chat/atoll/appearance/AppearancePlugin.java')
  assert.match(android, /@CapacitorPlugin\(name = "Appearance"\)/)
  assert.match(android, /void systemTheme\(PluginCall call\)/)
  assert.match(android, /result\.put\("authoritative", true\)/)
  assert.match(android, /handleOnConfigurationChanged\(Configuration newConfig\)/)
  assert.match(android, /notifyListeners\("change", detail\)/)
  const ios = text('../../capacitor-appearance/ios/Sources/AppearancePlugin/AppearancePlugin.swift')
  assert.match(ios, /public let jsName = "Appearance"/)
  assert.match(ios, /@objc func systemTheme\(_ call: CAPPluginCall\)/)
  assert.match(ios, /"authoritative": false/)
})

test('Trapeze keeps deep-link and launcher intent filters separate and cap add runs once', () => {
  const trapeze = text('../trapeze.yml')
  assert.match(trapeze, /<intent-filter android:autoVerify="false">/)
  assert.match(trapeze, /android\.intent\.action\.VIEW/)
  const pkg = read('../package.json')
  assert.equal(pkg.scripts['cap:add:android'], 'cap add android')
  assert.equal(pkg.scripts['cap:add:ios'], 'cap add ios')
})
