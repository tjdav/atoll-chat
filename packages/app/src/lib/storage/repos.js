/**
 * Repository layer over the SQLite driver.
 *
 * Each table gets a small typed-by-shape repo derived from the live schema
 * (PRAGMA table_info), so repositories can never drift from the migrations.
 * Feature tasks extend a repo through the `extras` option instead of
 * duplicating generic CRUD.
 */

/** Tables owned by the client database, in migration order. */
export const STORAGE_TABLES = Object.freeze([
  'users',
  'devices',
  'rooms',
  'room_members',
  'room_order',
  'messages',
  'message_versions',
  'reactions',
  'local_messages',
  'attachments',
  'read_state',
  'drafts',
  'outbox',
  'blocked_users',
  'user_preferences',
  'nicknames',
  'device_names',
  'sessions',
  'calls',
  'mls_rooms',
  'room_secrets',
  'sync_state',
  'processed_events',
  'ext_storage',
  'starred_items',
  'capsules',
  'capsule_versions',
  'capsule_assets_cache',
  'bots',
  'bot_grants',
  'bot_settings',
  'bot_commands',
  'bot_command_results',
  'bot_local_messages',
  'bot_inbox_threads',
  'bot_inbox_messages',
  'room_publisher_keys',
  'surface_state_cache',
  'bot_activity_cache'
])

const camelCase = (name) => name.replace(/_([a-z0-9])/g, (_, char) => char.toUpperCase())
const quote = (identifier) => `"${identifier}"`

/**
 * Builds the generic CRUD surface for one table.
 *
 * @param {import('./driver.js').SqliteDriver} driver
 * @param {string} table
 * @param {{ columns: string[], primaryKey: string[] }} shape
 */
export function createTableRepo(driver, table, { columns, primaryKey }) {
  if (!columns?.length) throw new Error(`Unknown storage table '${table}'`)

  const keyClause = primaryKey.map((column) => `${quote(column)} = ?`).join(' AND ')

  return {
    table,
    columns: [...columns],
    primaryKey: [...primaryKey],

    all () {
      return driver.all(`SELECT * FROM ${quote(table)}`)
    },

    async get (...key) {
      const rows = await driver.all(`SELECT * FROM ${quote(table)} WHERE ${keyClause}`, key)
      return rows[0] ?? null
    },

    async has (...key) {
      return (await this.get(...key)) !== null
    },

    upsert (row) {
      // Only the columns present in the row are written, so schema defaults
      // (metadata_version, send_state, ...) apply to omitted fields.
      const present = columns.filter((column) => row[column] !== undefined)
      const keys = primaryKey.filter((column) => present.includes(column))
      const updates = present.filter((column) => !keys.includes(column))
      const conflict = keys.length
        ? updates.length
          ? `ON CONFLICT (${keys.map(quote).join(', ')}) DO UPDATE SET ${updates
            .map((column) => `${quote(column)} = excluded.${quote(column)}`)
            .join(', ')}`
          : `ON CONFLICT (${keys.map(quote).join(', ')}) DO NOTHING`
        : ''
      const sql = `INSERT INTO ${quote(table)} (${present.map(quote).join(', ')}) VALUES (${present
        .map(() => '?')
        .join(', ')}) ${conflict}`
      return driver.run(sql, present.map((column) => row[column]))
    },

    remove (...key) {
      return driver.run(`DELETE FROM ${quote(table)} WHERE ${keyClause}`, key)
    },

    clear () {
      return driver.run(`DELETE FROM ${quote(table)}`)
    },

    count () {
      return driver.all(`SELECT COUNT(*) AS n FROM ${quote(table)}`).then((rows) => Number(rows[0]?.n ?? 0))
    }
  }
}

/**
 * Derives a repo for every known table from the live schema.
 *
 * @param {import('./driver.js').SqliteDriver} driver
 * @param {{ tables?: string[], extras?: Record<string, (driver: import('./driver.js').SqliteDriver, repo: object) => object> }} [options]
 */
export async function createRepos (driver, options = {}) {
  const tables = options.tables ?? STORAGE_TABLES
  const repos = {}

  for (const table of tables) {
    const info = await driver.all(`PRAGMA table_info(${quote(table)})`)
    if (!info.length) throw new Error(`Unknown storage table '${table}'`)

    const columns = info.map((column) => column.name)
    const primaryKey = info
      .filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((column) => column.name)

    const repo = createTableRepo(driver, table, { columns, primaryKey })
    Object.assign(repo, options.extras?.[table]?.(driver, repo) ?? {})
    repos[camelCase(table)] = repo
  }

  return repos
}

/**
 * Small key/value helpers for the `_meta` bookkeeping table.
 *
 * @param {import('./driver.js').SqliteDriver} driver
 */
export function createMetaRepo (driver) {
  return {
    async get (key) {
      const rows = await driver.all('SELECT value FROM _meta WHERE key = ?', [key])
      return rows[0]?.value ?? null
    },
    set (key, value) {
      return driver.run(
        'INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        [key, String(value)]
      )
    },
    remove (key) {
      return driver.run('DELETE FROM _meta WHERE key = ?', [key])
    },
    all () {
      return driver.all('SELECT key, value FROM _meta ORDER BY key')
    }
  }
}
