import { applyMigrations } from './migrations.js'
import { createMetaRepo, createRepos } from './repos.js'
import { createChatRepoExtras } from './chat-repos.js'

/**
 * Opens a per-user SQLite database, applies migrations and builds the
 * repository layer. Shared by the storage plugin and unit tests.
 *
 * @param {{ userId: string, createDriver: () => Promise<import('./driver.js').SqliteDriver> }} options
 */
export async function createSqliteStorage({ userId, createDriver }) {
  const driver = await createDriver()
  try {
    await applyMigrations(driver)
    return {
      userId,
      driver,
      repos: await createRepos(driver, { extras: createChatRepoExtras() }),
      meta: createMetaRepo(driver),
      close: () => driver.close()
    }
  } catch (error) {
    await driver.close().catch?.(() => {})
    throw error
  }
}
