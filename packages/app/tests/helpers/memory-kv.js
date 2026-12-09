/**
 * Minimal in-memory key/value store with the table API the tests used from the
 * retired IndexedDB store.
 */
export function createMemoryKv() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)
  }

  return {
    tables,
    async get(name, key) {
      return table(name).get(key) ?? null
    },
    async put(name, key, value) {
      table(name).set(key, value)
    },
    async delete(name, key) {
      table(name).delete(key)
    },
    async getAll(name) {
      return [...table(name).values()]
    },
    async clear(name) {
      table(name).clear()
    },
    async destroy() {
      tables.clear()
    }
  }
}
