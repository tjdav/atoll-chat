/**
 * Shared lifecycle for a mounted Capsule surface: creates the host element,
 * wires action events to the encrypted command bridge, fetches/decrypts state
 * snapshots, applies push updates and tears down on abort.
 */

import { formatBotCommandResult } from './command-result.js'

function applyStateToHost (host, value, signal) {
  let attempts = 0
  const apply = () => {
    if (signal.aborted) return
    const innerHost = host.querySelector('capsule-host')
    if (innerHost) {
      innerHost.state = value ?? {}
      return
    }
    if (attempts++ < 40) setTimeout(apply, 25)
  }
  apply()
}

export function createCapsuleSurfaceSession ({
  capsule,
  bot,
  i18n,
  roomId,
  model,
  signal,
  docked = false,
  onClose = null,
  onStatus = () => {}
} = {}) {
  const controller = new AbortController()
  const sessionSignal = controller.signal
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', () => controller.abort(), { once: true })

  const host = globalThis.__coralite__.dom.createElement('capsule-surface-host')
  host.setAttribute('capsule-id', model.capsuleId ?? '')
  host.setAttribute('version', model.version ?? '')
  host.setAttribute('room-id', roomId)
  host.setAttribute('bot-id', model.botId ?? '')
  host.setAttribute('surface-id', model.surface.id)
  host.setAttribute('kind', model.surface.kind)
  host.setAttribute('label', model.surface.label || model.surface.id)
  if (docked) host.setAttribute('docked', '')

  if (onClose) {
    host.addEventListener('capsule-surface-close', onClose, { signal: sessionSignal })
  }

  let activeSequence = -1
  let gated = false

  const setGated = (value) => {
    const next = Boolean(value)
    if (gated === next) return
    gated = next
    if (gated) host.setAttribute('data-gated', 'true')
    else host.removeAttribute('data-gated')
    const apply = () => {
      if (sessionSignal.aborted) return
      const inner = host.querySelector('capsule-host')
      if (inner) {
        inner.inert = gated
        if (gated) inner.setAttribute('aria-hidden', 'true')
        else inner.removeAttribute('aria-hidden')
        return
      }
      if (gated) setTimeout(apply, 25)
    }
    apply()
  }

  const applyActionResult = (result, text) => {
    if (!text && !result) return
    const apply = () => {
      if (sessionSignal.aborted) return
      const inner = host.querySelector('capsule-host')
      if (!inner) {
        setTimeout(apply, 25)
        return
      }
      const current = inner.state && typeof inner.state === 'object' ? inner.state : {}
      const resultObject = result && typeof result === 'object' && !Array.isArray(result) ? result : {}
      const next = { ...current, ...resultObject }
      if (text) {
        next.result = text
        next.lastResult = text
      }
      inner.state = next
    }
    apply()
  }

  const refresh = async ({ eventSequence = null } = {}) => {
    if (sessionSignal.aborted) return
    try {
      const hinted = Number(eventSequence)
      if (Number.isFinite(hinted) && hinted > 0 && hinted <= activeSequence) return
      const snapshot = await capsule.fetchSurfaceState(model.surface.id)
      if (sessionSignal.aborted) return
      if (snapshot?.bot_id && snapshot.bot_id !== model.botId) return
      const sequence = Number(snapshot?.sequence ?? 0)
      if (Number.isFinite(sequence) && sequence > 0 && sequence <= activeSequence) return
      const decrypted = await bot.decryptSurfaceState({ roomId, snapshot })
      if (sessionSignal.aborted) return
      if (Number.isFinite(sequence) && sequence > 0) activeSequence = sequence
      applyStateToHost(host, decrypted.state ?? {}, sessionSignal)
      setGated(false)
      onStatus('')
    } catch {
      if (!sessionSignal.aborted && model.surface.scope === 'session') {
        setGated(true)
        onStatus(i18n.t('bots.capsuleSessionJoinRequired'))
      }
    }
  }

  const bridge = capsule.createActionBridge({
    manifest: {
      capsuleId: model.capsuleId,
      version: model.version,
      actions: Array.isArray(model.meta?.actions) ? model.meta.actions : []
    },
    botId: model.botId,
    roomId,
    capsuleId: model.capsuleId,
    capsuleVersion: model.version,
    waitForResult: async (commandId) => {
      try {
        const key = await bot.ensureUserEncryptionKey()
        return await bot.waitForBotCommandResult({
          commandId,
          userSecret: key.secretKey ?? key,
          timeoutMs: 15_000,
          pollMs: 500,
          signal: sessionSignal
        })
      } catch {
        return { result: null }
      }
    },
    onPending: (pending) => {
      if (!sessionSignal.aborted) {
        onStatus(i18n.t('bots.capsuleActionPending', { commandId: pending?.commandId ?? '' }))
      }
    },
    onResult: (resolved) => {
      if (sessionSignal.aborted) return
      const text = formatBotCommandResult(resolved?.result)
      applyActionResult(resolved?.result, text)
      onStatus(text
        ? i18n.t('bots.capsuleActionResult', { text })
        : i18n.t('bots.capsuleActionCompleted'))
    },
    onError: (failure) => {
      if (sessionSignal.aborted) return
      const message = failure?.error ?? failure?.errors?.[0]?.message ?? i18n.t('bots.capsuleActionFailed')
      onStatus(message, true)
    }
  })

  host.addEventListener('capsule-action', (event) => {
    if (!event?.detail || gated) return
    void bridge.emit(event.detail)
  }, { signal: sessionSignal })

  bot.onSurfaceUpdated((payload) => {
    if (sessionSignal.aborted) return
    const surfaceId = payload?.surfaceId ?? payload?.surface_id
    if (surfaceId && surfaceId !== model.surface.id) return
    const botId = payload?.botId ?? payload?.bot_id
    if (botId && botId !== model.botId) return
    const sequence = Number(payload?.sequence)
    void refresh({ eventSequence: Number.isFinite(sequence) ? sequence : null })
  }, sessionSignal)

  sessionSignal.addEventListener('abort', () => {
    host.remove()
  }, { once: true })

  void refresh()

  return {
    host,
    refresh,
    destroy () {
      controller.abort()
    }
  }
}
