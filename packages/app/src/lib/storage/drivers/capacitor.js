/**
 * Capacitor mobile driver over `@capacitor-community/sqlite`.
 *
 * @param {{
 *   execute: (sql: string, params?: unknown[]) => Promise<unknown>,
 *   query: (sql: string, params?: unknown[]) => Promise<{ values?: unknown[] }>,
 *   run: (sql: string, params?: unknown[]) => Promise<{ changes?: { changes?: number } }>,
 *   beginTransaction: () => Promise<unknown>,
 *   commitTransaction: () => Promise<unknown>,
 *   rollbackTransaction: () => Promise<unknown>,
 *   close?: () => Promise<unknown>
 * }} database
 * @returns {import('../driver.js').SqliteDriver}
 */
export function wrapCapacitorDatabase(database) {
  let depth = 0

  return {
    async exec(sql) {
      await database.execute(sql)
    },
    async all(sql, params = []) {
      const result = await database.query(sql, params)
      return result?.values ?? []
    },
    async run(sql, params = []) {
      const result = await database.run(sql, params)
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
 * Opens (or creates) the per-user SQLite database on iOS/Android.
 *
 * @param {string} userId
 * @returns {Promise<import('../driver.js').SqliteDriver>}
 */
export async function createCapacitorSqliteDriver(userId) {
  const { CapacitorSQLite, SQLiteConnection } = await import('@capacitor-community/sqlite')
  const connection = new SQLiteConnection(CapacitorSQLite)
  const database = await connection.createConnection(`atoll_${userId}`, false, 'no-encryption', 1, false)
  await database.open()
  const driver = wrapCapacitorDatabase(database)
  await driver.exec('PRAGMA foreign_keys = ON')
  return driver
}
