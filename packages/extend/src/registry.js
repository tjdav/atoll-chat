/**
 * Registry for managing normalized extension definitions.
 */
export class ExtensionRegistry {
  #extensions = new Map()

  /**
   * Registers a normalized extension.
   *
   * @param {object} extension
   */
  add(extension) {
    if (!extension || !extension.id) {
      throw new Error('Cannot add extension without an id')
    }
    if (this.#extensions.has(extension.id)) {
      throw new Error(`Extension with id '${extension.id}' is already registered`)
    }
    this.#extensions.set(extension.id, extension)
  }

  /**
   * Retrieves an extension by ID.
   *
   * @param {string} id
   * @returns {object|undefined}
   */
  get(id) {
    return this.#extensions.get(id)
  }

  /**
   * Checks if an extension ID is registered.
   *
   * @param {string} id
   * @returns {boolean}
   */
  has(id) {
    return this.#extensions.has(id)
  }

  /**
   * Returns a frozen array of all registered extensions in registration order.
   *
   * @returns {readonly object[]}
   */
  list() {
    return Object.freeze(Array.from(this.#extensions.values()))
  }

  /**
   * Returns a frozen array of extensions declaring rail, sorted ascending by rail.order.
   *
   * @returns {readonly object[]}
   */
  byRailOrder() {
    const railExtensions = Array.from(this.#extensions.values())
      .filter((ext) => ext.rail !== null && ext.rail !== undefined)
      .sort((a, b) => (a.rail.order ?? 0) - (b.rail.order ?? 0))
    return Object.freeze(railExtensions)
  }

  /**
   * Resolves a route across detail, list, and overlay surfaces.
   *
   * @param {string} route
   * @returns {{ extension: object, surface: 'detail' | 'list' | 'overlay', config: object } | undefined}
   */
  resolveRoute(route) {
    for (const ext of this.#extensions.values()) {
      if (ext.detail && ext.detail.route === route) {
        return { extension: ext, surface: 'detail', config: ext.detail }
      }
      if (ext.list && ext.list.route === route) {
        return { extension: ext, surface: 'list', config: ext.list }
      }
      if (Array.isArray(ext.overlays)) {
        for (const overlay of ext.overlays) {
          if (overlay && overlay.route === route) {
            return { extension: ext, surface: 'overlay', config: overlay }
          }
        }
      }
    }
    return undefined
  }

  /**
   * Returns the extension owning route (across detail, list, and overlays).
   *
   * @param {string} route
   * @returns {object|undefined}
   */
  ownerOfRoute(route) {
    return this.resolveRoute(route)?.extension
  }

  /**
   * Checks whether `extensionId` legitimately owns the given custom element tag name.
   *
   * @param {string} extensionId
   * @param {string} tagName
   * @returns {boolean}
   */
  ownsComponent(extensionId, tagName) {
    const ext = this.#extensions.get(extensionId)
    if (!ext || typeof tagName !== 'string' || !tagName) return false
    const normalizedTag = tagName.toLowerCase()

    if (!ext.id.startsWith('core.')) {
      const slug = ext.id.split('.').pop()
      if (!normalizedTag.startsWith(`x-${slug}-`)) {
        return false
      }
    }

    if (ext.detail?.component?.toLowerCase() === normalizedTag) return true
    if (ext.list?.component?.toLowerCase() === normalizedTag) return true
    if (Array.isArray(ext.overlays)) {
      if (ext.overlays.some((o) => o?.component?.toLowerCase() === normalizedTag)) return true
    }
    if (Array.isArray(ext.slots)) {
      if (ext.slots.some((s) => s?.component?.toLowerCase() === normalizedTag)) return true
    }
    return false
  }

  /**
   * Returns the number of registered extensions.
   *
   * @returns {number}
   */
  size() {
    return this.#extensions.size
  }
}
