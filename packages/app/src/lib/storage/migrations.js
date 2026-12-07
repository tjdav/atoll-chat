import { MIGRATIONS } from './migrations.generated.js'

export { MIGRATIONS }

/** Number of migrations in this build; also the expected schema version. */
export const SCHEMA_VERSION = MIGRATIONS.length

const MIGRATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS _migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    applied_at INTEGER NOT NULL
  )`

/**
 * Lists the migration names already recorded in `_migrations`, oldest first.
 *
 * @param {import('./driver.js').SqliteDriver} driver
 * @returns {Promise<string[]>}
 */
export async function appliedMigrations(driver) {
  await driver.exec(MIGRATIONS_TABLE)
  const rows = await driver.all('SELECT name FROM _migrations ORDER BY id')
  return rows.map((row) => row.name)
}

/**
 * Applies every pending migration in order, each inside its own transaction.
 * Re-running is a no-op. A failed migration is rolled back and not recorded.
 *
 * @param {import('./driver.js').SqliteDriver} driver
 * @param {{ migrations?: Array<{ name: string, sql: string }>, now?: () => number, onApply?: (name: string) => void }} [options]
 * @returns {Promise<{ applied: string[], version: number }>}
 */
export async function applyMigrations(driver, options = {}) {
  const migrations = options.migrations ?? MIGRATIONS
  const now = options.now ?? (() => Date.now())

  await driver.exec('PRAGMA foreign_keys = ON')
  const done = new Set(await appliedMigrations(driver))
  const applied = []

  for (const migration of migrations) {
    if (done.has(migration.name)) continue
    await driver.transaction(async () => {
      await driver.exec(migration.sql)
      await driver.run('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)', [
        migration.name,
        now()
      ])
    })
    applied.push(migration.name)
    options.onApply?.(migration.name)
  }

  return { applied, version: migrations.length }
}
