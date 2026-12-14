import { definePlugin } from 'coralite'

/** Level 2, position 23 - read-aloud facade over the Web Speech API. */
export default definePlugin({
  name: 'speech',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ voices: () => [] })
  },
  client: {
    context: (_pluginContext) => (_instanceContext) => ({
      voices: () => globalThis.speechSynthesis?.getVoices?.() ?? [],

      speaking: () => Boolean(globalThis.speechSynthesis?.speaking),

      /**
       * Speaks text with the platform synthesizer.
       * @returns {Promise<boolean>} false when the browser has no speech API.
       */
      async speak (text, options = {}) {
        const synth = globalThis.speechSynthesis
        const Utterance = globalThis.SpeechSynthesisUtterance
        if (!synth || typeof Utterance !== 'function') return false
        if (options.cancel !== false) synth.cancel()
        const utterance = new Utterance(String(text ?? ''))
        if (options.voice) utterance.voice = options.voice
        if (typeof options.rate === 'number') utterance.rate = options.rate
        if (typeof options.pitch === 'number') utterance.pitch = options.pitch
        if (typeof options.lang === 'string') utterance.lang = options.lang
        if (typeof options.onEnd === 'function') {
          utterance.onend = () => options.onEnd()
          utterance.onerror = () => options.onEnd()
        }
        synth.speak(utterance)
        return true
      },

      stop: () => globalThis.speechSynthesis?.cancel?.()
    })
  }
})
