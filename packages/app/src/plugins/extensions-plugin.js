import { definePlugin } from 'coralite'
import { fileURLToPath } from 'node:url'
import { ExtensionRegistry, validateExtensionShape, validateLink } from '@atoll/extend'

/**
 * Level 4, position 33 — app extension host plugin (`name: 'extensions'`).
 *
 * Performs eager Phase 1 & Phase 2 validation on the server, registers host & extension
 * components via `server.components`, and statically imports `../lib/extensions/bootstrap.js`
 * inside `client.context` so Coralite's esbuild bundler includes all first-party extensions
 * and host services in the client runtime bundle.
 */
export default ({ extensions = [], components = [], mode } = {}) => {
  const runtimeMode = mode ?? (process.env.CORALITE_MODE || 'production')

  const registry = new ExtensionRegistry()
  for (const ext of extensions) {
    validateExtensionShape(ext)
    registry.add(ext)
  }

  const { warnings } = validateLink(registry)
  for (const w of warnings) {
    console.warn(`[extensions] ${w}`)
  }

  const pluginCallable = definePlugin({
    name: 'extensions',
    rootDir: process.cwd(),
    filePath: fileURLToPath(import.meta.url),

    server: {
      ...(components.length > 0 ? { components } : {}),
      context: (_pluginContext) => (_instanceContext) => ({
        registry,
        get: (id) => registry.get(id),
        list: () => registry.list(),
        byRailOrder: () => registry.byRailOrder(),
        ownerOfRoute: (route) => registry.ownerOfRoute(route),
        resolveRoute: (route) => registry.resolveRoute(route),
        size: () => registry.size()
      })
    },

    client: {
      config: {
        mode: { type: String, default: 'production' }
      },
      context: async (pluginContext) => {
        const { ExtensionRegistry: RegistryClass, ExtensionRuntime: RuntimeClass } = await import('@atoll/extend')
        const { extensions: exts, resolveServices, limits } = await import('../lib/extensions/bootstrap.js')

        const reg = new RegistryClass()
        for (const ext of exts) {
          reg.add(ext)
        }

        const effectiveMode = pluginContext?.config?.mode || 'production'
        let runtime = null
        let booted = false

        return (instanceContext) => {
          if (!runtime) {
            const services = resolveServices(instanceContext)
            runtime = new RuntimeClass({
              registry: reg,
              services,
              mode: effectiveMode,
              limits
            })
            if (!booted) {
              booted = true
              if (instanceContext?.command && typeof instanceContext.command.register === 'function') {
                runtime.registerCommands(instanceContext.command)
              }
              runtime.registerAll()
            }
          }

          return {
            registry: reg,
            runtime,
            get: (id) => reg.get(id),
            list: () => reg.list(),
            byRailOrder: () => reg.byRailOrder(),
            ownerOfRoute: (route) => reg.ownerOfRoute(route),
            resolveRoute: (route) => reg.resolveRoute(route),
            size: () => reg.size(),
            activate: (id, inv) => runtime.activate(id, inv),
            deactivate: (id) => runtime.deactivate(id),
            isActive: (id) => runtime.isActive(id),
            emit: (fromId, event, detail) => runtime.emit(fromId, event, detail),
            getSlotFillers: (slotKey, inv) => runtime.getSlotFillers(slotKey, inv),
            registerMount: (el, meta) => runtime.registerMount(el, meta),
            updateScope: (el, scope) => runtime.updateScope(el, scope),
            bindComponent: (opts) => runtime.bindComponent(opts),
            createCtxFor: (id, inv) => runtime.createCtxFor(id, inv)
          }
        }
      }
    }
  })

  return pluginCallable({ mode: runtimeMode })
}
