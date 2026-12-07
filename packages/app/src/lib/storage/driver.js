/**
 * The minimal SQLite surface every storage backend implements.
 *
 * Concrete drivers live next to their platform: node:sqlite for tests,
 * sqlite-wasm + OPFS for web, Capacitor SQLite for mobile, and tauri-plugin-sql
 * for desktop. The migration runner and repositories only ever see this shape.
 *
 * @typedef {object} SqliteDriver
 * @property {(sql: string) => Promise<void>} exec Run one or more statements without params.
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} all
 *   Run a query and return every row.
 * @property {(sql: string, params?: unknown[]) => Promise<{ changes: number }>} run
 *   Run a statement and report the number of changed rows.
 * @property {<T>(fn: () => Promise<T>) => Promise<T>} transaction
 *   Run `fn` atomically; nested calls join the outer transaction.
 * @property {() => Promise<void>} close
 */

/** Connection-level PRAGMAs required by the client data model (§5.1). */
export const CONNECTION_PRAGMAS = Object.freeze([
  'PRAGMA foreign_keys = ON',
  'PRAGMA busy_timeout = 5000'
])

/**
 * Applies the required connection PRAGMAs.
 *
 * @param {SqliteDriver} driver
 */
export async function configureDriver(driver) {
  for (const pragma of CONNECTION_PRAGMAS) {
    await driver.exec(pragma)
  }
}
