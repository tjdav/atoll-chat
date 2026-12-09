import { nativePlatform } from '../native-bridges.js'

/**
 * Selects the SQLite driver for the current platform.
 *
 * - Tauri (macOS/Windows/Linux) → tauri-plugin-sql
 * - Capacitor (iOS/Android) → @capacitor-community/sqlite
 * - Web → sqlite-wasm in an OPFS worker
 *
 * @param {{ userId?: string, platform?: string, web?: object, driver?: object, loaders?: object }} [options]
 * @returns {Promise<import('./driver.js').SqliteDriver>}
 */
export async function createStorageDriver(options = {}) {
  const {
    userId = 'anon',
    platform = nativePlatform(),
    web = {},
    driver = null,
    loaders = {}
  } = options
  if (driver) return driver

  const load = {
    tauri: async () => (await import('./drivers/tauri.js')).createTauriSqliteDriver,
    capacitor: async () => (await import('./drivers/capacitor.js')).createCapacitorSqliteDriver,
    web: async () => (await import('./drivers/web.js')).createWebSqliteDriver,
    ...loaders
  }

  if (platform === 'tauri') {
    return (await load.tauri())(userId)
  }

  if (platform !== 'web' && platform !== 'unknown') {
    return (await load.capacitor())(userId)
  }

  const webDriver = (await load.web())({
    ...web,
    openConfig: { ...(web.openConfig ?? {}), filename: `/atoll_${userId}.db` }
  })
  await webDriver.open()
  return webDriver
}
