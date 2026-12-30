import { definePlugin } from 'coralite'

/** Extensions, final canonical position — Capsule generated UI validation/mount bridge. */
export default definePlugin({
  name: 'capsule',
  server: { context: (_pluginContext) => (_instanceContext) => ({ validate: () => ({ valid: false }) }) },
  client: {
    context: async () => {
      const host = await import('../lib/bot/capsule-host.js')
      const surfaceState = await import('../lib/bot/surface-state.js')
      const bridge = await import('../lib/bot/capsule-bridge.js')
      const { createBotApi } = await import('../lib/bot/api.js')
      return (instanceContext) => {
        const api = createBotApi()
        const enabled = async () => {
          try {
            const capabilities = await instanceContext?.capabilities?.get?.() ?? {}
            return Boolean(capabilities.bots_enabled && capabilities.capsules_enabled)
          } catch { return false }
        }
        const createSurfaceStateCache = (options = {}) => surfaceState.createSurfaceStateCache({
          repo: options.repo ?? instanceContext?.storage?.repos?.surfaceStateCache ?? instanceContext?.repos?.surfaceStateCache,
          ...options
        })
        return {
          enabled,
          surfaceState,
          createSurfaceStateCache,
          mergeSurfaceSnapshot: surfaceState.mergeSurfaceSnapshot,
          validateSource: (source, tag, coralite) => host.validateCapsuleSource(source, tag, coralite ?? globalThis.window?.__coralite__),
          mount: (options) => {
            const result = host.mountCapsule({ ...options, coralite: options?.coralite ?? globalThis.window?.__coralite__ })
            if (!result.mounted) {
              if (instanceContext?.store?.set) instanceContext.store.set('toast', { message: `Capsule failed: ${result.error}`, kind: 'error' })
              return result
            }
            return result
          },
          fetchManifest: async (capsuleId, version) => {
            if (!(await enabled())) throw Object.assign(new Error('capsules_disabled'), { code: 'capsules_disabled' })
            return api.getManifest(capsuleId, version)
          },
          fetchSurfaceState: async (surfaceId) => {
            if (!(await enabled())) throw Object.assign(new Error('capsules_disabled'), { code: 'capsules_disabled' })
            return api.getSurfaceState(surfaceId)
          },
          validateEvent: (manifest, event) => bridge.validateCapsuleEvent(manifest, event),
          createActionBridge: (options) => bridge.createCapsuleActionBridge({ api, ...options }),
          createAssetResolver: (options) => bridge.createCapsuleAssetResolver({ api, ...options }),
          parseAssetRef: bridge.parseAtollAssetRef
        }
      }
    }
  }
})
