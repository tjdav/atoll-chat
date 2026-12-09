import { DatabaseSync } from 'node:sqlite'

/**
 * In-memory node:sqlite driver implementing the app's SqliteDriver contract.
 * Used by unit tests so they exercise the real SQLite code paths.
 *
 * @param {DatabaseSync} [database]
 */
export function createNodeDriver(database = new DatabaseSync(':memory:')) {
  const db = database
  let depth = 0

  return {
    db,
    async exec(sql) {
      db.exec(sql)
    },
    async all(sql, params = []) {
      return db.prepare(sql).all(...params)
    },
    async run(sql, params = []) {
      return { changes: Number(db.prepare(sql).run(...params).changes) }
    },
    async transaction(fn) {
      if (depth > 0) return fn()
      depth += 1
      db.exec('BEGIN')
      try {
        const result = await fn()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      } finally {
        depth -= 1
      }
    },
    async close() {
      db.close()
    }
  }
}
