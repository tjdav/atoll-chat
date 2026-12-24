import { definePlugin } from 'coralite'

/**
 * Level 2, position 23 - read-aloud facade.
 *
 * Uses the tracked native Capacitor Speech plugin on Android/iOS (Android
 * TextToSpeech / iOS AVSpeechSynthesizer) and falls back to the Web Speech API
 * on desktop/web. Availability is exposed so the UI can disable read-aloud
 * controls instead of silently doing nothing when no synthesizer exists.
 */
export default definePlugin({
  name: 'speech',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      voices: () => [],
      availability: () => 'unavailable',
      ready: () => Promise.resolve('unavailable'),
      available: () => Promise.resolve(false),
      onAvailabilityChange: () => () => {},
      onVoicesChange: () => () => {},
      refreshVoices: async () => [],
      speaking: () => false,
      speak: async () => false,
      stop: () => {}
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { callNative } = await import('../lib/native-bridges.js')

      const getNativeSpeech = () => {
        const plugin = globalThis.window?.Capacitor?.Plugins?.Speech
        if (!plugin || typeof plugin.speak !== 'function' || typeof plugin.available !== 'function') return null
        return plugin
      }
      const webSynth = () => globalThis.speechSynthesis
      const webSupported = () => Boolean(webSynth() && typeof globalThis.SpeechSynthesisUtterance === 'function')
      const readWebVoices = () => {
        const voices = webSynth()?.getVoices?.() ?? []
        return Array.from(voices)
      }
      const unwrapBool = (result) => {
        if (result && typeof result === 'object' && 'available' in result) return Boolean(result.available)
        return Boolean(result)
      }

      let backend = getNativeSpeech() ? 'native' : 'web'
      let availability = 'unknown'
      let voicesCache = []
      let activeUtteranceId = null
      let utteranceCounter = 0
      let nativeListenerPromise = null
      let webVoiceListenerInstalled = false
      const endCallbacks = new Map()
      const availabilityListeners = new Set()
      const voiceListeners = new Set()

      const setAvailability = (next) => {
        if (availability === next) return
        availability = next
        for (const listener of [...availabilityListeners]) {
          try {
            listener(availability)
          } catch {}
        }
      }
      const notifyVoices = () => {
        for (const listener of [...voiceListeners]) {
          try {
            listener(voicesCache)
          } catch {}
        }
      }
      const installWebVoiceListener = () => {
        if (webVoiceListenerInstalled) return
        const synth = webSynth()
        if (typeof synth?.addEventListener !== 'function') return
        webVoiceListenerInstalled = true
        synth.addEventListener('voiceschanged', () => {
          if (backend !== 'web') return
          voicesCache = readWebVoices()
          notifyVoices()
        })
      }
      const loadNativeVoices = async () => {
        const result = await callNative('Speech', 'voices')
        const list = Array.isArray(result) ? result : (Array.isArray(result?.voices) ? result.voices : [])
        voicesCache = list
          .filter((voice) => voice && (voice.id || voice.name))
          .map((voice) => ({
            id: voice.id ?? voice.name,
            name: voice.name ?? voice.id,
            language: voice.language ?? '',
            local: voice.local !== false
          }))
        notifyVoices()
        return voicesCache
      }
      const ensureNativeListener = async () => {
        if (nativeListenerPromise) return nativeListenerPromise
        const plugin = getNativeSpeech()
        if (!plugin || typeof plugin.addListener !== 'function') {
          nativeListenerPromise = Promise.resolve()
          return nativeListenerPromise
        }
        nativeListenerPromise = Promise.resolve()
          .then(() => plugin.addListener('speechEnd', (event) => {
            const id = event?.utteranceId ?? event?.id ?? null
            if (!id) return
            if (activeUtteranceId === id) activeUtteranceId = null
            const callback = endCallbacks.get(id)
            if (!callback) return
            endCallbacks.delete(id)
            try {
              callback(event)
            } catch {}
          }))
          .catch(() => {})
        return nativeListenerPromise
      }

      const initializeNative = async () => {
        try {
          const result = await callNative('Speech', 'available')
          if (!unwrapBool(result)) {
            if (webSupported()) return fallbackToWeb()
            setAvailability('unavailable')
            return 'unavailable'
          }
          await ensureNativeListener()
          await loadNativeVoices()
          setAvailability('available')
          return 'available'
        } catch {
          if (webSupported()) return fallbackToWeb()
          setAvailability('unavailable')
          return 'unavailable'
        }
      }
      const fallbackToWeb = () => {
        backend = 'web'
        voicesCache = readWebVoices()
        installWebVoiceListener()
        setAvailability('available')
        return 'available'
      }

      let readyPromise
      if (backend === 'native') {
        readyPromise = initializeNative()
      } else {
        voicesCache = readWebVoices()
        if (webSupported()) {
          installWebVoiceListener()
          availability = 'available'
          readyPromise = Promise.resolve('available')
        } else {
          availability = 'unavailable'
          readyPromise = Promise.resolve('unavailable')
        }
      }

      return (_instanceContext) => ({
        availability: () => availability,
        ready: () => readyPromise,
        available: () => readyPromise.then((state) => state === 'available'),
        onAvailabilityChange: (listener) => {
          if (typeof listener !== 'function') return () => {}
          availabilityListeners.add(listener)
          return () => availabilityListeners.delete(listener)
        },
        voices: () => {
          if (backend === 'web') voicesCache = readWebVoices()
          return voicesCache
        },
        refreshVoices: async () => {
          if (backend === 'native') {
            const state = await readyPromise
            if (state !== 'available') return []
            return loadNativeVoices()
          }
          voicesCache = readWebVoices()
          notifyVoices()
          return voicesCache
        },
        onVoicesChange: (listener) => {
          if (typeof listener !== 'function') return () => {}
          voiceListeners.add(listener)
          return () => voiceListeners.delete(listener)
        },
        speaking: () => (backend === 'native'
          ? activeUtteranceId !== null
          : Boolean(webSynth()?.speaking)),

        async speak (text, options = {}) {
          const value = String(text ?? '')
          if (!value) return false

          if (backend === 'native') {
            const state = await readyPromise
            if (state !== 'available') return false
            const id = options.utteranceId ?? `speech-${Date.now()}-${++utteranceCounter}`
            const voice = options.voice
            const voiceId = typeof voice === 'string' ? voice : (voice?.id ?? voice?.name ?? null)
            const language = options.lang ?? options.language ??
              (typeof globalThis.document !== 'undefined' ? globalThis.document.documentElement?.lang : null) ??
              null
            const rate = Number(options.rate)
            const pitch = Number(options.pitch)
            if (typeof options.onEnd === 'function') endCallbacks.set(id, options.onEnd)
            activeUtteranceId = id
            try {
              await ensureNativeListener()
              const result = await callNative('Speech', 'speak', {
                text: value,
                rate: Number.isFinite(rate) ? rate : 1,
                pitch: Number.isFinite(pitch) ? pitch : 1,
                voice: voiceId,
                language: language || null,
                cancel: options.cancel !== false,
                utteranceId: id
              })
              const started = Boolean(result?.started ?? result)
              if (!started) {
                if (activeUtteranceId === id) activeUtteranceId = null
                endCallbacks.delete(id)
                return false
              }
              return true
            } catch {
              if (activeUtteranceId === id) activeUtteranceId = null
              endCallbacks.delete(id)
              return false
            }
          }

          const synth = webSynth()
          const Utterance = globalThis.SpeechSynthesisUtterance
          if (!synth || typeof Utterance !== 'function') return false
          if (options.cancel !== false) synth.cancel()
          const utterance = new Utterance(value)
          if (options.voice) utterance.voice = options.voice
          if (typeof options.rate === 'number') utterance.rate = options.rate
          if (typeof options.pitch === 'number') utterance.pitch = options.pitch
          const language = options.lang ?? options.language ??
            (typeof globalThis.document !== 'undefined' ? globalThis.document.documentElement?.lang : null)
          if (typeof language === 'string' && language) utterance.lang = language
          if (typeof options.onEnd === 'function') {
            let finished = false
            const finish = (event) => {
              if (finished) return
              finished = true
              options.onEnd(event)
            }
            utterance.onend = () => finish({ cancelled: false })
            utterance.onerror = () => finish({ cancelled: false, error: 'speech_error' })
          }
          synth.speak(utterance)
          return true
        },

        stop () {
          if (backend === 'native') {
            const pending = Array.from(endCallbacks.entries())
            endCallbacks.clear()
            activeUtteranceId = null
            try {
              const result = callNative('Speech', 'stop')
              if (result && typeof result.catch === 'function') result.catch(() => {})
            } catch {}
            for (const [id, callback] of pending) {
              try {
                callback({ utteranceId: id, cancelled: true })
              } catch {}
            }
            return
          }
          webSynth()?.cancel?.()
        }
      })
    }
  }
})
