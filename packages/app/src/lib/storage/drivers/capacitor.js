/**
 * Capacitor mobile driver over `@capacitor-community/sqlite`.
 *
 * The plugin serializes Blob parameters differently per platform: Android
 * expects `{ type: 'Buffer', data: number[] }`, while iOS accepts the bridge's
 * numeric-key object produced by a Uint8Array. Query results are byte arrays on
 * both platforms and are restored to Uint8Array for the app layer.
 *
 * @param {{
 *   execute: (sql: string, transaction?: boolean) => Promise<unknown>,
 *   query: (sql: string, params?: unknown[]) => Promise<{ values?: unknown[] }>,
 *   run: (sql: string, params?: unknown[], transaction?: boolean) => Promise<{ changes?: { changes?: number } }>,
 *   beginTransaction: () => Promise<unknown>,
 *   commitTransaction: () => Promise<unknown>,
 *   rollbackTransaction: () => Promise<unknown>,
 *   close?: () => Promise<unknown>
 * }} database
 * @param {{ platform?: string }} [options]
 * @returns {import('../driver.js').SqliteDriver}
 */
export function wrapCapacitorDatabase(database, options = {}) {
  const platform = options.platform ?? globalThis.window?.Capacitor?.getPlatform?.() ?? ''
  const encodeValue = (value) => {
    if (platform !== 'android') return value
    if (value instanceof Uint8Array) return { type: 'Buffer', data: Array.from(value) }
    if (value instanceof ArrayBuffer) return { type: 'Buffer', data: Array.from(new Uint8Array(value)) }
    return value
  }
  const decodeRow = (row) => {
    if (!row || typeof row !== 'object') return row
    for (const [key, value] of Object.entries(row)) {
      if (Array.isArray(value) && value.every((item) => typeof item === 'number')) {
        row[key] = Uint8Array.from(value)
      }
    }
    return row
  }
  let depth = 0

  return {
    async exec(sql) {
      // Inside our explicit transaction the plugin must not open another one.
      await database.execute(sql, depth === 0)
    },
    async all(sql, params = []) {
      const result = await database.query(sql, params.map(encodeValue))
      return (result?.values ?? []).map(decodeRow)
    },
    async run(sql, params = []) {
      const result = await database.run(sql, params.map(encodeValue), depth === 0)
      return { changes: Number(result?.changes?.changes ?? 0) }
    },
    async transaction(fn) {
      if (depth > 0) return fn()
      depth += 1
      await database.beginTransaction()
      try {
        const result = await fn()
        await database.commitTransaction()
        return result
      } catch (error) {
        await database.rollbackTransaction()
        throw error
      } finally {
        depth -= 1
      }
    },
    async close() {
      await database.close?.()
    }
  }
}

/**
 * Creates (or recovers) a native connection. A WebView reload destroys the
 * previous JS context without closing the native connection, so the plugin
 * still reports the database name as existing until it is closed.
 *
 * @param {object} connection SQLiteConnection instance
 * @param {string} name database name
 */
export async function openCapacitorConnection(connection, name) {
  const create = () => connection.createConnection(name, false, 'no-encryption', 1, false)
  try {
    return await create()
  } catch (error) {
    if (!/already exists/i.test(String(error?.message ?? error))) throw error
    await connection.closeConnection(name, false).catch(() => {})
    return create()
  }
}

/**
 * Opens (or creates) the per-user SQLite database on iOS/Android.
 *
 * @param {string} userId
 * @returns {Promise<import('../driver.js').SqliteDriver>}
 */
export async function createCapacitorSqliteDriver(userId) {
  const { CapacitorSQLite, SQLiteConnection } = await import('@capacitor-community/sqlite')
  const connection = new SQLiteConnection(CapacitorSQLite)
  const database = await openCapacitorConnection(connection, `atoll_${userId}`)
  await database.open()
  const driver = wrapCapacitorDatabase(database)
  await driver.exec('PRAGMA foreign_keys = ON')
  return driver
}
