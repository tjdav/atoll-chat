/**
 * Selects the SQLite driver for the current platform.
 *
 * - Tauri (macOS/Windows/Linux) → tauri-plugin-sql
 * - Capacitor (iOS/Android) → @capacitor-community/sqlite
 * - Web → sqlite-wasm in an OPFS worker
 *
 * @param {{ userId?: string, platform?: string, web?: object }} [options]
 * @returns {Promise<import('./driver.js').SqliteDriver>}
 */
export async function createStorageDriver(options = {}) {
  const { userId = 'anon', platform = 'web', web = {}, driver = null } = options
  if (driver) return driver

  if (platform === 'tauri') {
    const { createTauriSqliteDriver } = await import('./drivers/tauri.js')
    return createTauriSqliteDriver(userId)
  }

  if (platform !== 'web' && platform !== 'unknown') {
    const { createCapacitorSqliteDriver } = await import('./drivers/capacitor.js')
    return createCapacitorSqliteDriver(userId)
  }

  const { createWebSqliteDriver } = await import('./drivers/web.js')
  // One OPFS database file per user.
  const webDriver = createWebSqliteDriver({
    ...web,
    openConfig: { ...(web.openConfig ?? {}), filename: `/atoll_${userId}.db` }
  })
  await webDriver.open()
  return webDriver
}
