import { definePlugin } from 'coralite'

/**
 * Level 2, position 23 - read-aloud facade.
 *
 * Mobile/native platforms use the tracked Capacitor Speech plugin (Android
 * TextToSpeech / iOS AVSpeechSynthesizer) and mobile web uses the Web Speech
 * API. Desktop/tablet web and Tauri run Kokoro-82M locally through ONNX
 * Runtime Web, with Web Speech as a fallback when Kokoro is unavailable.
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
      stop: () => {},
      getModelInfo: async () => null,
      downloadModel: async () => null,
      deleteModel: async () => false
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')
      const kokoro = await import('../lib/speech/kokoro.js')
      const segmentation = await import('../lib/speech/segmentation.js')
      const loader = await import('../lib/transcription/model-loader.js')

      return (instanceContext) => {
        const getNativeSpeech = () => {
          const plugin = globalThis.window?.Capacitor?.Plugins?.Speech
          if (!plugin || typeof plugin.speak !== 'function' || typeof plugin.available !== 'function') return null
          return plugin
        }
        const webSynth = () => globalThis.speechSynthesis
        const webSupported = () => Boolean(webSynth() && typeof globalThis.SpeechSynthesisUtterance === 'function')
        const readWebVoices = () => Array.from(webSynth()?.getVoices?.() ?? [])
        const unwrapBool = (result) => {
          if (result && typeof result === 'object' && 'available' in result) return Boolean(result.available)
          return Boolean(result)
        }
        const platformCategory = () => {
          try {
            return instanceContext?.platform?.category?.() ?? null
          } catch {
            return null
          }
        }
        const nativeRuntime = () => {
          const platformName = nativePlatform()
          return platformName === 'ios' || platformName === 'android'
        }
        const supportsKokoroRuntime = () => (
          typeof WebAssembly !== 'undefined' &&
          typeof (globalThis.AudioContext ?? globalThis.webkitAudioContext) === 'function'
        )

        const nativePlugin = getNativeSpeech()
        const isMobile = nativeRuntime() || platformCategory() === 'mobile'
        let backend
        if (nativePlugin) backend = 'native'
        else if (isMobile) backend = webSupported() ? 'web' : 'unavailable'
        else if (platformCategory() && platformCategory() !== 'mobile') backend = 'kokoro'
        else backend = webSupported() ? 'web' : 'unavailable'

        let availability = backend === 'web' ? 'available' : backend === 'unavailable' ? 'unavailable' : 'unknown'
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
        const notifyModelChanged = () => {
          try {
            globalThis.dispatchEvent?.(new CustomEvent('atoll:speech-model-changed'))
          } catch {}
        }

        // ---- Web Speech (mobile web / fallback) ----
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
        const initializeWeb = () => {
          backend = 'web'
          voicesCache = readWebVoices()
          installWebVoiceListener()
          setAvailability('available')
          notifyVoices()
          return 'available'
        }

        // ---- Native Capacitor Speech ----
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
              if (webSupported()) return initializeWeb()
              setAvailability('unavailable')
              return 'unavailable'
            }
            await ensureNativeListener()
            await loadNativeVoices()
            setAvailability('available')
            return 'available'
          } catch {
            if (webSupported()) return initializeWeb()
            setAvailability('unavailable')
            return 'unavailable'
          }
        }
        const fallbackToWeb = () => {
          if (webSupported()) return initializeWeb()
          setAvailability('unavailable')
          return 'unavailable'
        }

        // ---- Kokoro local TTS (desktop/tablet web + Tauri) ----
        const kokoroCacheStore = loader.createModelCache({ name: loader.TTS_CACHE_NAME })
        let kokoroManifest = null
        let kokoroManifestUrl = null
        let kokoroModelId = kokoro.KOKORO_MODEL_ID
        let kokoroModelEntry = null
        let kokoroEngine = null
        let kokoroEnginePromise = null
        let kokoroVoicesLoaded = false
        let audioContext = null
        let activeKokoroJob = null
        let kokoroDownloadAbort = null

        const manifestUrlFor = async () => {
          if (kokoroManifestUrl) return kokoroManifestUrl
          const caps = await instanceContext?.capabilities?.get?.().catch?.(() => null)
          const base = caps?.tts_models_base_url || caps?.stt_models_base_url
          if (!base) return '/models/manifest.json'
          try {
            const origin = globalThis.location?.href ?? 'http://localhost/'
            return new URL('/models/manifest.json', new URL(base, origin)).href
          } catch {
            return '/models/manifest.json'
          }
        }
        const loadKokoroCatalog = async () => {
          if (!kokoroManifest) {
            kokoroManifestUrl = await manifestUrlFor()
            kokoroManifest = await loader.loadManifest({
              manifestUrl: kokoroManifestUrl,
              fetchFn: globalThis.fetch,
              cacheStore: kokoroCacheStore
            })
          }
          kokoroModelEntry = loader.findModelEntry(kokoroManifest, 'tts', kokoro.KOKORO_MODEL_ID)
          if (!kokoroModelEntry) {
            const section = loader.manifestSection(kokoroManifest, 'tts')
            const models = Array.isArray(section.models) ? section.models : []
            kokoroModelEntry = models.find((model) => /kokoro/i.test(String(model?.id ?? ''))) ?? null
            if (kokoroModelEntry) kokoroModelId = kokoroModelEntry.id
          }
          return kokoroModelEntry
        }
        const publishKokoroVoices = async () => {
          if (kokoroVoicesLoaded) return voicesCache
          const caps = await instanceContext?.capabilities?.get?.().catch?.(() => null)
          const ttsModels = Array.isArray(caps?.tts_models) ? caps.tts_models : []
          const listed = ttsModels.find((model) => model?.id === kokoroModelId) ??
            ttsModels.find((model) => /kokoro/i.test(String(model?.id ?? '')))
          if (Array.isArray(listed?.voices) && listed.voices.length > 0) {
            voicesCache = listed.voices
              .filter((voice) => voice?.id)
              .map((voice) => ({
                id: voice.id,
                name: voice.id,
                language: voice.language ?? kokoro.languageForVoice(voice.id),
                local: true
              }))
          } else if (kokoroManifest) {
            voicesCache = kokoro.voiceIdsFromManifest(kokoroManifest, kokoroModelId).map((id) => ({
              id,
              name: id,
              language: kokoro.languageForVoice(id),
              local: true
            }))
          }
          kokoroVoicesLoaded = true
          notifyVoices()
          return voicesCache
        }
        const initializeKokoro = async () => {
          try {
            const model = await loadKokoroCatalog()
            if (!model) throw new Error('kokoro_model_unavailable')
            backend = 'kokoro'
            await publishKokoroVoices()
            setAvailability('available')
            return 'available'
          } catch {
            return fallbackToWeb()
          }
        }
        const ensureKokoroEngine = async (options = {}) => {
          if (kokoroEngine) return kokoroEngine
          if (kokoroEnginePromise) return kokoroEnginePromise
          if (!kokoroModelEntry && !(await loadKokoroCatalog())) {
            throw new Error('kokoro_model_unavailable')
          }
          const baseUrl = loader.kindBaseUrl(kokoroManifest, 'tts')
          kokoroEnginePromise = kokoro.createKokoroEngine({
            manifest: kokoroManifest,
            modelId: kokoroModelId,
            baseUrl,
            cacheStore: kokoroCacheStore,
            fetchFn: globalThis.fetch,
            signal: options.signal,
            onProgress: options.onProgress,
            wasmPaths: options.wasmPaths,
            device: options.device
          }).then((engine) => {
            kokoroEngine = engine
            return engine
          }).catch((error) => {
            kokoroEnginePromise = null
            throw error
          })
          return kokoroEnginePromise
        }
        const ensureKokoroModel = async ({ onProgress, signal } = {}) => {
          if (!kokoroModelEntry && !(await loadKokoroCatalog())) {
            const error = new Error('kokoro_model_unavailable')
            error.code = 'kokoro_model_unavailable'
            throw error
          }
          await loader.ensureModelEntry({
            manifest: kokoroManifest,
            kind: 'tts',
            model: kokoroModelEntry,
            baseUrl: loader.kindBaseUrl(kokoroManifest, 'tts'),
            cacheStore: kokoroCacheStore,
            fetchFn: globalThis.fetch,
            signal,
            onProgress
          })
        }
        const getAudioContext = async () => {
          const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext
          if (typeof AudioCtx !== 'function') throw new Error('speech_audio_unavailable')
          audioContext ??= new AudioCtx()
          if (audioContext.state === 'suspended' && typeof audioContext.resume === 'function') {
            await audioContext.resume().catch?.(() => {})
          }
          return audioContext
        }

        const finishKokoroJob = (job, event = { cancelled: false }) => {
          if (!job || job.finished) return
          job.finished = true
          if (activeKokoroJob === job) activeKokoroJob = null
          try {
            job.onEnd?.(event)
          } catch {}
        }
        const stopKokoro = (cancelled = true) => {
          const job = activeKokoroJob
          if (kokoroDownloadAbort) {
            try { kokoroDownloadAbort.abort() } catch {}
            kokoroDownloadAbort = null
          }
          if (!job) return
          job.cancelled = true
          try { job.source?.stop?.() } catch {}
          job.source = null
          try { job.resolveStarted?.(false) } catch {}
          finishKokoroJob(job, { cancelled })
        }
        const playKokoroSamples = (job, samples, sampleRate) => new Promise((resolve, reject) => {
          if (job.cancelled) {
            resolve()
            return
          }
          const ctx = audioContext
          if (!ctx) {
            reject(new Error('speech_audio_unavailable'))
            return
          }
          const buffer = ctx.createBuffer(1, samples.length, sampleRate || kokoro.KOKORO_SAMPLE_RATE)
          buffer.copyToChannel(samples, 0)
          const source = ctx.createBufferSource()
          source.buffer = buffer
          source.connect(ctx.destination)
          job.source = source
          source.onended = () => {
            if (job.source === source) job.source = null
            resolve()
          }
          try {
            source.start()
          } catch (error) {
            job.source = null
            reject(error)
          }
        })
        const speakKokoro = async (value, options = {}) => {
          const sentences = segmentation.segmentSentences(value)
          if (sentences.length === 0) return false
          if (options.cancel !== false) stopKokoro(true)
          const job = {
            cancelled: false,
            finished: false,
            source: null,
            onEnd: options.onEnd,
            resolveStarted: null,
            started: new Promise((resolve) => { job.resolveStarted = resolve })
          }
          activeKokoroJob = job
          const voice = typeof options.voice === 'string'
            ? options.voice
            : (options.voice?.id ?? options.voice?.name ?? kokoro.KOKORO_DEFAULT_VOICE)
          const speed = Number(options.rate) || 1
          const run = async () => {
            try {
              const controller = new AbortController()
              kokoroDownloadAbort = controller
              await ensureKokoroModel({
                onProgress: options.onProgress,
                signal: controller.signal
              })
              if (kokoroDownloadAbort === controller) kokoroDownloadAbort = null
              if (job.cancelled) {
                job.resolveStarted?.(false)
                return
              }
              const engine = await ensureKokoroEngine({
                signal: controller.signal,
                onProgress: options.onProgress,
                wasmPaths: options.wasmPaths,
                device: options.device
              })
              if (job.cancelled) {
                job.resolveStarted?.(false)
                return
              }
              await getAudioContext()
              let started = false
              for (const sentence of sentences) {
                if (job.cancelled) break
                const audio = await engine.synthesize(sentence, { voice, speed })
                if (job.cancelled) break
                const played = playKokoroSamples(job, audio.samples, audio.sampleRate)
                if (!started) {
                  started = true
                  job.resolveStarted?.(true)
                }
                await played
              }
              if (!job.cancelled) {
                job.resolveStarted?.(true)
                finishKokoroJob(job, { cancelled: false })
              }
            } catch (error) {
              job.resolveStarted?.(false)
              if (job.cancelled) finishKokoroJob(job, { cancelled: true })
              else finishKokoroJob(job, { cancelled: false, error: 'speech_error' })
            }
          }
          void run()
          return job.started
        }

        const readyPromise = (() => {
          if (backend === 'native') return initializeNative()
          if (backend === 'web') {
            voicesCache = readWebVoices()
            installWebVoiceListener()
            return Promise.resolve('available')
          }
          if (backend === 'kokoro') {
            if (!supportsKokoroRuntime()) return Promise.resolve(fallbackToWeb())
            return initializeKokoro()
          }
          setAvailability('unavailable')
          return Promise.resolve('unavailable')
        })()

        const speakWithSystem = async (value, options = {}) => {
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
        }

        const modelInfo = async () => {
          if (backend !== 'kokoro') return null
          try {
            if (!kokoroModelEntry) await loadKokoroCatalog()
            if (!kokoroModelEntry) return null
            const downloaded = await loader.getDownloadedKindModels({
              manifest: kokoroManifest,
              kind: 'tts',
              cacheStore: kokoroCacheStore
            })
            const sizeBytes = Number(kokoroModelEntry.size_bytes) ||
              (kokoroModelEntry.files ?? []).reduce((sum, file) => sum + (Number(file.size_bytes) || 0), 0)
            return {
              backend: 'kokoro',
              modelId: kokoroModelEntry.id,
              sizeBytes,
              downloaded: downloaded.some((model) => model.id === kokoroModelEntry.id)
            }
          } catch {
            return null
          }
        }

        return {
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
            if (backend === 'web') {
              voicesCache = readWebVoices()
              notifyVoices()
              return voicesCache
            }
            if (backend === 'kokoro') {
              kokoroVoicesLoaded = false
              return publishKokoroVoices()
            }
            return []
          },
          onVoicesChange: (listener) => {
            if (typeof listener !== 'function') return () => {}
            voiceListeners.add(listener)
            return () => voiceListeners.delete(listener)
          },
          speaking: () => {
            if (backend === 'native') return activeUtteranceId !== null
            if (backend === 'web') return Boolean(webSynth()?.speaking)
            if (backend === 'kokoro') return Boolean(activeKokoroJob)
            return false
          },

          async speak (text, options = {}) {
            const value = String(text ?? '')
            if (!value) return false
            if (backend === 'kokoro') {
              const state = await readyPromise
              if (state !== 'available') return false
              if (backend === 'kokoro') return speakKokoro(value, options)
            }
            return speakWithSystem(value, options)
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
            if (backend === 'kokoro') {
              stopKokoro(true)
              return
            }
            webSynth()?.cancel?.()
          },

          /** Local model management for the Kokoro desktop/tablet backend. */
          getModelInfo: modelInfo,

          async downloadModel (options = {}) {
            if (backend !== 'kokoro') return null
            await ensureKokoroModel(options)
            notifyModelChanged()
            return modelInfo()
          },

          async deleteModel () {
            if (backend !== 'kokoro') return false
            stopKokoro(true)
            if (kokoroEngine) {
              try { kokoroEngine.dispose?.() } catch {}
              kokoroEngine = null
              kokoroEnginePromise = null
            }
            if (!kokoroManifest) await loadKokoroCatalog().catch(() => null)
            const deleted = await loader.deleteKindModel(kokoroModelId, {
              manifest: kokoroManifest,
              kind: 'tts',
              cacheStore: kokoroCacheStore
            })
            if (deleted) notifyModelChanged()
            return deleted
          }
        }
      }
    }
  }
})
