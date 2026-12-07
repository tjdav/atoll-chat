/**
 * Tauri desktop driver over `tauri-plugin-sql`.
 *
 * The Rust plugin owns the SQLite connection (sqlx); this adapter maps it onto
 * the shared SqliteDriver contract.
 *
 * @param {{
 *   execute: (sql: string, params?: unknown[]) => Promise<{ rowsAffected?: number } | undefined>,
 *   select: (sql: string, params?: unknown[]) => Promise<unknown[]>,
 *   close?: () => Promise<boolean | void>
 * }} database
 * @returns {import('../driver.js').SqliteDriver}
 */
export function wrapTauriDatabase(database) {
  let depth = 0

  return {
    async exec(sql) {
      await database.execute(sql)
    },
    all(sql, params = []) {
      return database.select(sql, params)
    },
    async run(sql, params = []) {
      const result = await database.execute(sql, params)
      return { changes: Number(result?.rowsAffected ?? 0) }
    },
    async transaction(fn) {
      if (depth > 0) return fn()
      depth += 1
      await database.execute('BEGIN')
      try {
        const result = await fn()
        await database.execute('COMMIT')
        return result
      } catch (error) {
        await database.execute('ROLLBACK')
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
 * Opens (or creates) the per-user SQLite database through Tauri.
 *
 * @param {string} userId
 * @returns {Promise<import('../driver.js').SqliteDriver>}
 */
export async function createTauriSqliteDriver(userId) {
  const { default: Database } = await import('@tauri-apps/plugin-sql')
  const database = await Database.load(`sqlite:atoll_${userId}.db`)
  const driver = wrapTauriDatabase(database)
  await driver.exec('PRAGMA foreign_keys = ON')
  return driver
}
