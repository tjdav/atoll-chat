import {
  clearActiveInstance,
  classifyInstanceOrigin,
  forgetInstance,
  getActiveInstance,
  getDevInstanceOrigin,
  isLoopbackOrigin,
  isNativeRuntime,
  listSavedInstances,
  parseAtollIslandInput,
  parseCustomDomainInput,
  rememberInstance,
  setActiveInstance,
  validateInstance
} from './instance.js'
import { instanceErrorMessage } from './auth/errors.js'

const TYPE_LABEL_KEYS = {
  island: 'instance.typeIsland',
  custom: 'instance.typeCustom',
  development: 'instance.typeDevelopment'
}

export function setupInstancePicker ({ root, signal, i18n, capabilities, onSwitched, onReset, onConnectStart, onConnectResult, afterConnect = '/' } = {}) {
  const q = (selector) => root.querySelector(selector)
  const modeButtons = [...root.querySelectorAll('[data-instance-mode]')]
  const panels = [...root.querySelectorAll('[data-instance-panel]')]
  const islandInput = q('[data-instance-input="island"]')
  const customInput = q('[data-instance-input="custom"]')
  const errorEl = q('[data-instance-error]')
  const currentCard = q('[data-instance-current]')
  const currentHostEl = q('[data-instance-current-host]')
  const currentTypeEl = q('[data-instance-current-type]')
  const savedList = q('[data-instance-saved-list]')
  const savedSection = q('[data-instance-saved-section]')
  const warningEl = q('[data-instance-warning]')
  const resetBtn = q('[data-instance-reset]')

  let mode = 'island'
  let busy = false
  let activeOrigin = ''

  const confirmButton = () => root.querySelector('[data-modal-confirm]')
  const typeLabel = (origin) => {
    const type = isLoopbackOrigin(origin) ? 'development' : classifyInstanceOrigin(origin)
    return i18n.t(TYPE_LABEL_KEYS[type] ?? TYPE_LABEL_KEYS.custom)
  }

  const clearError = () => {
    if (!errorEl) return
    errorEl.textContent = ''
    errorEl.hidden = true
  }

  const showError = (err) => {
    if (!errorEl) return
    errorEl.textContent = instanceErrorMessage(err, i18n)
    errorEl.hidden = false
  }

  const setBusy = (value) => {
    busy = value
    const button = confirmButton()
    if (button) button.disabled = value
    root.toggleAttribute('data-instance-busy', value)
  }

  const readTarget = () => {
    const raw = mode === 'island' ? islandInput?.value : customInput?.value
    return mode === 'island' ? parseAtollIslandInput(raw) : parseCustomDomainInput(raw)
  }

  const updateWarning = () => {
    if (!warningEl) return
    if (!activeOrigin) {
      warningEl.hidden = true
      return
    }
    let target = null
    try {
      target = readTarget()
    } catch {}
    warningEl.hidden = !target || target.origin === activeOrigin
  }

  const updateReset = () => {
    if (!resetBtn) return
    resetBtn.hidden = !isNativeRuntime() || !activeOrigin
  }

  const setMode = (nextMode, { focus = false } = {}) => {
    mode = nextMode === 'custom' ? 'custom' : 'island'
    root.dataset.pickerMode = mode
    for (const button of modeButtons) {
      const selected = button.dataset.instanceMode === mode
      button.setAttribute('aria-selected', String(selected))
      button.tabIndex = selected ? 0 : -1
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.instancePanel !== mode
    }
    if (focus) {
      const input = mode === 'island' ? islandInput : customInput
      input?.focus?.()
    }
    clearError()
    updateWarning()
  }

  const prefillFromOrigin = (origin) => {
    if (!origin) {
      if (islandInput) islandInput.value = ''
      if (customInput) customInput.value = ''
      setMode('island')
      return
    }
    const type = classifyInstanceOrigin(origin)
    if (type === 'island') {
      try {
        const parsed = parseAtollIslandInput(origin)
        setMode('island')
        if (islandInput) islandInput.value = parsed.slug
        return
      } catch {}
    }
    if (type === 'custom') {
      try {
        setMode('custom')
        if (customInput) customInput.value = new URL(origin).host
        return
      } catch {}
    }
    // Development/loopback origins are not normal picker entries.
    setMode('island')
  }

  const renderCurrent = () => {
    if (!currentCard || !currentHostEl || !currentTypeEl) return
    if (!activeOrigin) {
      currentCard.dataset.type = 'unconfigured'
      currentHostEl.textContent = i18n.t('instance.noServerSelected')
      currentTypeEl.textContent = i18n.t('instance.chooseServer')
      return
    }
    let host = activeOrigin
    try {
      host = new URL(activeOrigin).host
    } catch {}
    currentCard.dataset.type = isLoopbackOrigin(activeOrigin) ? 'development' : classifyInstanceOrigin(activeOrigin)
    currentHostEl.textContent = host
    currentTypeEl.textContent = typeLabel(activeOrigin)
  }

  const renderSaved = () => {
    if (!savedList || !savedSection) return
    savedList.replaceChildren()
    const saved = listSavedInstances()
    const candidates = []
    const add = (origin) => {
      if (!origin || isLoopbackOrigin(origin) || candidates.includes(origin)) return
      candidates.push(origin)
    }
    if (activeOrigin && !getDevInstanceOrigin()) add(activeOrigin)
    for (const origin of saved) add(origin)
    savedSection.hidden = candidates.length === 0
    for (const origin of candidates) {
      let host = origin
      try {
        host = new URL(origin).host
      } catch {}
      const row = document.createElement('li')
      row.className = `instance-list__row${origin === activeOrigin ? ' instance-list__row--active' : ''}`
      const main = document.createElement('button')
      main.type = 'button'
      main.className = 'instance-list__main'
      main.setAttribute('data-testid', 'saved-instance')
      const hostEl = document.createElement('span')
      hostEl.textContent = host
      const badge = document.createElement('small')
      badge.textContent = typeLabel(origin)
      main.append(hostEl, badge)
      main.addEventListener('click', () => {
        prefillFromOrigin(origin)
        clearError()
      }, { signal })
      row.appendChild(main)
      if (saved.includes(origin) && origin !== activeOrigin) {
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'instance-list__remove'
        remove.setAttribute('data-testid', 'remove-instance')
        remove.setAttribute('aria-label', i18n.t('instance.removeServer', { host }))
        remove.textContent = '×'
        remove.addEventListener('click', (event) => {
          event.stopPropagation()
          forgetInstance(origin)
          renderSaved()
        }, { signal })
        row.appendChild(remove)
      }
      savedList.appendChild(row)
    }
  }

  const refresh = () => {
    clearError()
    activeOrigin = getActiveInstance()
    renderCurrent()
    renderSaved()
    updateReset()
    updateWarning()
  }

  const connect = async () => {
    if (busy) return false
    onConnectStart?.()
    clearError()
    let target
    try {
      target = readTarget()
    } catch (err) {
      showError(err)
      onConnectResult?.(false, err)
      return false
    }
    if (target.mode === 'island' && mode === 'custom') {
      setMode('island')
      if (islandInput) islandInput.value = target.slug
      clearError()
    }

    if (!isNativeRuntime()) {
      if (target.origin === location.origin) {
        onSwitched?.({ origin: target.origin, type: classifyInstanceOrigin(target.origin), sameOrigin: true })
        onConnectResult?.(true)
        return true
      }
      rememberInstance(target.origin)
      location.assign(`${target.origin}/`)
      onConnectResult?.(true)
      return true
    }

    setBusy(true)
    try {
      const result = await validateInstance(target.origin)
      setActiveInstance(result.origin)
      rememberInstance(result.origin)
      await capabilities?.refresh?.(result.origin)
      refresh()
      await onSwitched?.({ origin: result.origin, type: classifyInstanceOrigin(result.origin), sameOrigin: false })
      onConnectResult?.(true)
      const destination = typeof afterConnect === 'function'
        ? afterConnect(result.origin)
        : afterConnect
      globalThis.location?.replace?.(destination || '/')
      return true
    } catch (err) {
      showError(err)
      onConnectResult?.(false, err)
      return false
    } finally {
      setBusy(false)
    }
  }

  const reset = async () => {
    clearError()
    clearActiveInstance()
    capabilities?.clear?.()
    await onReset?.()
    if (isNativeRuntime()) {
      globalThis.location?.replace?.('/')
      return
    }
    refresh()
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => setMode(button.dataset.instanceMode, { focus: true }), { signal })
  }
  for (const input of [islandInput, customInput]) {
    if (!input) continue
    input.addEventListener('input', () => {
      clearError()
      if (input === customInput) {
        const value = customInput.value
        if (/atoll\.chat/i.test(value)) {
          try {
            const parsed = parseAtollIslandInput(value)
            if (parsed.mode === 'island') {
              setMode('island')
              if (islandInput) islandInput.value = parsed.slug
              islandInput?.focus?.()
              return
            }
          } catch {}
        }
      }
      updateWarning()
    }, { signal })
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      void connect()
    }, { signal })
  }
  resetBtn?.addEventListener('click', () => { void reset() }, { signal })

  const initialActive = getActiveInstance()
  refresh()
  if (initialActive && !getDevInstanceOrigin()) prefillFromOrigin(initialActive)
  else setMode('island')
  updateWarning()

  return { connect, refresh, reset, setMode }
}
