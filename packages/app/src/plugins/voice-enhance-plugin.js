import { definePlugin } from 'coralite'

/** Level 2, position 26 — shared GigaEdge Enhance voice pipeline for calls, sessions, and recordings. */
export default definePlugin({
  name: 'voiceEnhance',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      scopes: () => ['calls', 'sessions', 'recordings'],
      isSupported: () => false,
      isNoiseCancellationEnabled: () => true,
      setNoiseCancellation: () => true,
      subscribe: () => () => {},
      isEchoCancellationEnabled: () => true,
      setEchoCancellation: () => true,
      subscribeEcho: () => () => {
      },
      preload: async () => false,
      prime: () => null,
      acquire: async () => ({
        stream: null,
        mediaState: 'no-device',
        error: 'Voice enhancement is client-only',
        noiseCancellation: true,
        echoCancellation: true,
        state: 'fallback',
        usesAudioContext: false,
        setNoiseCancellation: async () => true,
        setEchoCancellation: async () => true,
        setReferences: () => {
        },
        dispose: () => {
        }
      })
    })
  },
  client: {
    context: async (_pluginContext) => {
      const voiceEnhance = await import('../lib/media/voice-enhance.js')
      return (instanceContext) => {
        const preferences = instanceContext.preferences
        const scopes = [...voiceEnhance.VOICE_ENHANCE_SCOPES]
        const activeByScope = new Map()
        const scopeSubscriptions = new Map()
        let preloadPromise = null
        let sharedAudioContext = null
        let sharedAudioContextCtor = null
        let activeEnhancedHandles = 0
        let idleCloseTimer = null

        const audioContextCtor = () => globalThis.AudioContext ?? globalThis.webkitAudioContext

        const closeSharedContext = () => {
          const context = sharedAudioContext
          sharedAudioContext = null
          sharedAudioContextCtor = null
          if (!context || context.state === 'closed') {
            return
          }
          try {
            const closing = context.close?.()
            if (closing && typeof closing.catch === 'function') {
              closing.catch(() => {
              })
            }
          } catch {
          }
        }

        const scheduleIdleClose = () => {
          if (activeEnhancedHandles > 0 || !sharedAudioContext) {
            return
          }
          if (idleCloseTimer) {
            clearTimeout(idleCloseTimer)
          }
          idleCloseTimer = setTimeout(() => {
            idleCloseTimer = null
            if (activeEnhancedHandles > 0) {
              return
            }
            closeSharedContext()
          }, 15_000)
          idleCloseTimer?.unref?.()
        }

        const ensureSharedAudioContext = () => {
          const Ctor = audioContextCtor()
          if (typeof Ctor !== 'function') {
            return null
          }
          if (!sharedAudioContext || sharedAudioContextCtor !== Ctor || sharedAudioContext.state === 'closed') {
            closeSharedContext()
            try {
              sharedAudioContext = new Ctor()
              sharedAudioContextCtor = Ctor
            } catch {
              sharedAudioContext = null
              sharedAudioContextCtor = null
              return null
            }
          }
          return sharedAudioContext
        }

        const primeContext = ({ scheduleIdle = true } = {}) => {
          const context = ensureSharedAudioContext()
          if (!context) {
            return null
          }
          if (idleCloseTimer) {
            clearTimeout(idleCloseTimer)
            idleCloseTimer = null
          }
          if (context.state === 'suspended' || context.state === 'interrupted') {
            try {
              const resumed = context.resume?.()
              if (resumed && typeof resumed.catch === 'function') {
                resumed.catch(() => {
                })
              }
            } catch {
            }
          }
          if (scheduleIdle && activeEnhancedHandles === 0) {
            scheduleIdleClose()
          }
          return context
        }

        const prime = () => primeContext()

        if (typeof globalThis.addEventListener === 'function') {
          globalThis.addEventListener('pointerdown', prime, { passive: true })
          globalThis.addEventListener('keydown', prime)
          globalThis.addEventListener('touchstart', prime, { passive: true })
        }

        const isNoiseCancellationEnabled = (scope) => {
          const key = voiceEnhance.voiceEnhanceSettingKey(scope)
          return preferences.get(key) !== false
        }

        const setNoiseCancellation = (scope, enabled) => {
          const key = voiceEnhance.voiceEnhanceSettingKey(scope)
          const value = Boolean(enabled)
          preferences.set(key, value)
          return value
        }

        const subscribe = (scope, callback, signal) => {
          const key = voiceEnhance.voiceEnhanceSettingKey(scope)
          return preferences.subscribe(key, (value) => callback(value !== false), { signal })
        }

        const isEchoCancellationEnabled = (scope) => {
          const key = voiceEnhance.voiceEnhanceEchoSettingKey(scope)
          return preferences.get(key) !== false
        }

        const setEchoCancellation = (scope, enabled) => {
          const key = voiceEnhance.voiceEnhanceEchoSettingKey(scope)
          const value = Boolean(enabled)
          preferences.set(key, value)
          return value
        }

        const subscribeEcho = (scope, callback, signal) => {
          const key = voiceEnhance.voiceEnhanceEchoSettingKey(scope)
          return preferences.subscribe(key, (value) => callback(value !== false), { signal })
        }

        const ensureScopeSubscription = (scope) => {
          if (scopeSubscriptions.has(scope)) {
            return
          }
          const noiseUnsub = preferences.subscribe(voiceEnhance.voiceEnhanceSettingKey(scope), (value) => {
            const enabled = value !== false
            for (const handle of activeByScope.get(scope) ?? []) {
              try {
                const result = handle.setNoiseCancellation(enabled)
                if (result && typeof result.catch === 'function') {
                  result.catch(() => {
                  })
                }
              } catch {
              }
            }
          })
          const echoUnsub = preferences.subscribe(voiceEnhance.voiceEnhanceEchoSettingKey(scope), (value) => {
            const enabled = value !== false
            for (const handle of activeByScope.get(scope) ?? []) {
              try {
                const result = handle.setEchoCancellation(enabled)
                if (result && typeof result.catch === 'function') {
                  result.catch(() => {
                  })
                }
              } catch {
              }
            }
          })
          scopeSubscriptions.set(scope, () => {
            noiseUnsub?.()
            echoUnsub?.()
          })
        }

        const isSupported = () => voiceEnhance.isVoiceEnhanceSupported(globalThis)

        const preload = () => {
          if (!isSupported()) {
            return Promise.resolve(false)
          }
          if (!preloadPromise) {
            preloadPromise = voiceEnhance.preloadVoiceEnhanceAssets()
              .then((ok) => {
                if (!ok) {
                  preloadPromise = null
                }
                return ok
              })
              .catch(() => {
                preloadPromise = null
                return false
              })
          }
          return preloadPromise
        }

        const acquire = async (options = {}) => {
          const scope = voiceEnhance.normalizeVoiceEnhanceScope(options.scope)
          const audio = options.audio !== false
          const enabled = options.noiseCancellation === undefined
            ? isNoiseCancellationEnabled(scope)
            : Boolean(options.noiseCancellation)
          const echoEnabled = options.echoCancellation === undefined
            ? isEchoCancellationEnabled(scope)
            : Boolean(options.echoCancellation)
          let audioContext = null
          if (audio) {
            audioContext = primeContext({ scheduleIdle: false })
            if (audioContext && audioContext.state && audioContext.state !== 'running') {
              try {
                const resumed = audioContext.resume?.()
                if (resumed && typeof resumed.then === 'function') {
                  await resumed.catch(() => {
                  })
                }
              } catch {
              }
              if (audioContext.state !== 'running') {
                audioContext = null
              }
            }
          }
          let handle
          try {
            handle = await voiceEnhance.acquireEnhancedMedia({
              ...options,
              scope,
              noiseCancellation: enabled,
              echoCancellation: echoEnabled,
              audioContext,
              env: globalThis,
              loadSdk: options.loadSdk ?? null
            })
          } catch (error) {
            if (activeEnhancedHandles === 0) {
              scheduleIdleClose()
            }
            throw error
          }
          if (handle.usesAudioContext) {
            activeEnhancedHandles += 1
            if (idleCloseTimer) {
              clearTimeout(idleCloseTimer)
              idleCloseTimer = null
            }
          } else if (activeEnhancedHandles === 0) {
            scheduleIdleClose()
          }
          const originalDispose = handle.dispose
          let disposed = false
          handle.dispose = () => {
            if (disposed) {
              return
            }
            disposed = true
            if (activeByScope.has(scope)) {
              const set = activeByScope.get(scope)
              set.delete(handle)
              if (set.size === 0) {
                activeByScope.delete(scope)
              }
            }
            originalDispose()
            if (handle.usesAudioContext) {
              activeEnhancedHandles = Math.max(0, activeEnhancedHandles - 1)
              if (activeEnhancedHandles === 0) {
                scheduleIdleClose()
              }
            }
          }
          if (handle.stream) {
            ensureScopeSubscription(scope)
            let set = activeByScope.get(scope)
            if (!set) {
              set = new Set()
              activeByScope.set(scope, set)
            }
            set.add(handle)
          }
          return handle
        }

        return {
          scopes: () => [...scopes],
          isSupported,
          isNoiseCancellationEnabled,
          setNoiseCancellation,
          subscribe,
          isEchoCancellationEnabled,
          setEchoCancellation,
          subscribeEcho,
          preload,
          prime,
          acquire
        }
      }
    }
  }
})
