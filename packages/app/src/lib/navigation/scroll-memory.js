import {
  ITEM_SCROLL_ATTRS,
  normalizeScrollSnapshot,
  normalizeScrollState
} from './route-snapshot.js'

const SCROLLABLE_OVERFLOW = /(?:auto|scroll)/
const CHAT_SCROLLER_SELECTOR = 'chat-thread-view .chat-thread__messages'
const PRIMARY_SCROLLER_SELECTOR = [
  '.ui-modal__content',
  '.settings-outlet',
  '.ui-panel__body',
  '.nested-view__body',
  '[data-scroll-memory]'
].join(',')
const ITEM_SELECTOR = ITEM_SCROLL_ATTRS.map((attr) => `[${attr}]`).join(',')
const DEFAULT_RESTORE_TIMEOUT_MS = 3000

const isChatRoute = (route) => route?.rail === 'core.chat' && route?.detail === 'chat'
const isChatScroller = (element) => Boolean(element?.matches?.(CHAT_SCROLLER_SELECTOR))

const isElementDisplayed = (element) => {
  if (!element?.isConnected) return false
  if (element.closest?.('[hidden], [inert], [aria-hidden="true"]')) return false
  const style = globalThis.getComputedStyle?.(element)
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
  const rect = element.getBoundingClientRect?.()
  return Boolean(rect && rect.width > 1 && rect.height > 1)
}

const isScrollableY = (element) => {
  const style = globalThis.getComputedStyle?.(element)
  return Boolean(style && SCROLLABLE_OVERFLOW.test(style.overflowY))
}

/**
 * Finds the main vertical scroller inside a shell pane. Hidden panes,
 * inert subpages and overlays are ignored, so settings subpages resolve to
 * their active modal body instead of the panel behind them.
 */
export function findPrimaryScrollContainer(pane) {
  if (!pane) return null
  const chatScroller = pane.querySelector(CHAT_SCROLLER_SELECTOR)
  if (chatScroller && isElementDisplayed(chatScroller)) return chatScroller

  const candidates = []
  for (const element of pane.querySelectorAll(PRIMARY_SCROLLER_SELECTOR)) {
    if (!isElementDisplayed(element) || !isScrollableY(element)) continue
    candidates.push(element)
  }
  if (candidates.length > 0) {
    const overflowing = candidates.find((element) => element.scrollHeight > element.clientHeight + 1)
    return overflowing ?? candidates[0]
  }

  // Fallback for future/third-party surfaces that use a custom scroll class.
  for (const element of pane.querySelectorAll('*')) {
    if (!isElementDisplayed(element) || !isScrollableY(element)) continue
    if (element.scrollHeight > element.clientHeight + 1) return element
  }
  return null
}

const keyAttributeFor = (element) => {
  for (const attr of ITEM_SCROLL_ATTRS) {
    const value = element.getAttribute?.(attr)
    if (value) return { attr, value }
  }
  return null
}

const captureGenericScroller = (scroller) => {
  const scrollerRect = scroller.getBoundingClientRect()
  const top = Math.max(0, Math.round(scroller.scrollTop))
  for (const element of scroller.querySelectorAll(ITEM_SELECTOR)) {
    if (!isElementDisplayed(element)) continue
    const key = keyAttributeFor(element)
    if (!key) continue
    const rect = element.getBoundingClientRect()
    if (rect.bottom <= scrollerRect.top + 0.5) continue
    if (rect.top >= scrollerRect.bottom - 0.5) break
    return normalizeScrollState({
      type: 'item',
      attr: key.attr,
      value: key.value,
      offset: Math.round(rect.top - scrollerRect.top),
      top
    })
  }
  return normalizeScrollState({ type: 'offset', top })
}

const captureChatScrollerDom = (scroller) => {
  const pageSize = Math.trunc(Number(scroller.dataset?.chatPageSize) || 50)
  const atBottom = scroller.scrollHeight <= scroller.clientHeight + 8 ||
    scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8
  if (atBottom) {
    return normalizeScrollState({
      type: 'chat',
      atBottom: true,
      anchorMessageId: null,
      anchorLocalId: null,
      anchorOffset: 0,
      anchorTimestamp: null,
      pageSize
    })
  }
  const scrollerRect = scroller.getBoundingClientRect()
  for (const element of scroller.querySelectorAll('.chat-msg-row, .chat-local-msg')) {
    const rect = element.getBoundingClientRect()
    if (rect.bottom <= scrollerRect.top + 0.5) continue
    if (rect.top >= scrollerRect.bottom - 0.5) break
    const isLocal = element.matches('.chat-local-msg')
    const bubble = isLocal ? null : (element.querySelector('[data-message-id]') ?? (element.matches('[data-message-id]') ? element : null))
    const anchorMessageId = bubble?.dataset?.messageId ?? null
    const anchorLocalId = isLocal ? (element.dataset?.localMessageId ?? null) : null
    if (!anchorMessageId && !anchorLocalId) continue
    const timestamp = Number(
      element.dataset?.messageTimestamp ??
      bubble?.dataset?.messageTimestamp ??
      element.dataset?.localMessageTimestamp ??
      0
    )
    return normalizeScrollState({
      type: 'chat',
      atBottom: false,
      anchorMessageId,
      anchorLocalId,
      anchorOffset: Math.round(rect.top - scrollerRect.top),
      anchorTimestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null,
      pageSize
    })
  }
  return normalizeScrollState({ type: 'offset', top: Math.max(0, Math.round(scroller.scrollTop)) })
}

const requestCustomCapture = (route, paneName) => {
  if (paneName !== 'detail' || !isChatRoute(route)) return null
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return null
  let captured = null
  globalThis.dispatchEvent(new CustomEvent('atoll:scroll-capture', {
    detail: {
      route,
      pane: paneName,
      offer: (state) => {
        if (captured == null) captured = normalizeScrollState(state)
      }
    }
  }))
  return captured
}

export function capturePaneScroll(pane, paneName, route) {
  const custom = requestCustomCapture(route, paneName)
  if (custom) return custom
  const scroller = findPrimaryScrollContainer(pane)
  if (!scroller) return null
  if (isChatScroller(scroller)) return captureChatScrollerDom(scroller)
  return captureGenericScroller(scroller)
}

export function captureScrollSnapshot({ listPane, detailPane, route }) {
  const scroll = {}
  const list = capturePaneScroll(listPane, 'list', route)
  if (list) scroll.list = list
  const detail = capturePaneScroll(detailPane, 'detail', route)
  if (detail) scroll.detail = detail
  return normalizeScrollSnapshot(scroll)
}

const abortableDelay = (signal, ms) => new Promise((resolve) => {
  if (signal?.aborted) {
    resolve(false)
    return
  }
  let done = false
  const finish = (value) => {
    if (done) return
    done = true
    globalThis.clearTimeout?.(timer)
    signal?.removeEventListener?.('abort', onAbort)
    resolve(value)
  }
  const onAbort = () => {
    globalThis.clearTimeout?.(timer)
    finish(false)
  }
  const timer = globalThis.setTimeout?.(() => finish(true), ms)
  signal?.addEventListener?.('abort', onAbort, { once: true })
  if (!globalThis.setTimeout) finish(true)
})

const timeoutAfter = (signal, ms) => new Promise((resolve) => {
  abortableDelay(signal, ms).then(() => resolve({ timedOut: true }))
})

const findKeyedElement = (scroller, saved) => {
  if (saved.type !== 'item') return null
  try {
    return scroller.querySelector(`[${saved.attr}="${CSS.escape(saved.value)}"]`)
  } catch {
    return null
  }
}

const applyAnchor = (scroller, element, offset) => {
  const scrollerRect = scroller.getBoundingClientRect()
  const elementRect = element.getBoundingClientRect()
  const delta = (elementRect.top - scrollerRect.top) - Number(offset || 0)
  const next = Math.max(0, scroller.scrollTop + delta)
  scroller.scrollTop = next
  return Math.abs(scroller.scrollTop - next) <= 1
}

const applyTop = (scroller, top) => {
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const next = Math.max(0, Math.min(Number(top) || 0, max))
  scroller.scrollTop = next
  return next
}

async function restoreGenericPane(pane, saved, { signal, timeoutMs }) {
  const deadline = Date.now() + timeoutMs
  let sawKeyedAt = null
  let scrollerFoundAt = null
  let anchorSeenAt = null
  while (!signal?.aborted) {
    const scroller = findPrimaryScrollContainer(pane)
    if (scroller) {
      if (saved.type === 'item') {
        const element = findKeyedElement(scroller, saved)
        if (element) {
          if (anchorSeenAt == null) anchorSeenAt = Date.now()
          applyAnchor(scroller, element, saved.offset)
          // Re-apply across a couple of frames: list components can hydrate
          // or swap rows shortly after mount, which resets their scrollTop.
          if (Date.now() - anchorSeenAt >= 240) {
            applyAnchor(scroller, element, saved.offset)
            return true
          }
        } else if (anchorSeenAt == null) {
          if (sawKeyedAt == null && scroller.querySelector(ITEM_SELECTOR)) {
            sawKeyedAt = Date.now()
          } else if (sawKeyedAt != null && Date.now() - sawKeyedAt >= 350) {
            applyTop(scroller, saved.top)
            return true
          }
        }
      } else {
        if (scrollerFoundAt == null) scrollerFoundAt = Date.now()
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
        applyTop(scroller, saved.top)
        const reached = saved.top <= max + 1
        const target = Math.min(Number(saved.top) || 0, max)
        if (reached && Math.abs(scroller.scrollTop - target) <= 1) return true
        if (Date.now() - scrollerFoundAt >= 450) {
          applyTop(scroller, saved.top)
          return true
        }
      }
    }
    if (Date.now() >= deadline) {
      const fallback = findPrimaryScrollContainer(pane)
      if (fallback) applyTop(fallback, saved.top ?? 0)
      return false
    }
    if (!(await abortableDelay(signal, 40))) return false
  }
  return false
}

async function requestChatRestore(route, saved, { signal, deadline }) {
  while (!signal?.aborted) {
    let accepted = null
    if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      globalThis.dispatchEvent(new CustomEvent('atoll:scroll-restore', {
        detail: {
          route,
          pane: 'detail',
          scroll: saved,
          signal,
          accept: (completion) => {
            if (accepted) return
            accepted = Promise.resolve(completion ?? true)
          }
        }
      }))
    }
    if (accepted) {
      const remaining = Math.max(50, deadline - Date.now())
      const outcome = await Promise.race([
        accepted.then((value) => ({ timedOut: false, value }), () => ({ timedOut: false, value: false })),
        timeoutAfter(signal, remaining)
      ])
      return outcome.timedOut ? false : outcome.value !== false
    }
    if (Date.now() >= deadline) return false
    if (!(await abortableDelay(signal, 40))) return false
  }
  return false
}

export async function restorePaneScroll(pane, paneName, route, saved, options = {}) {
  const normalized = normalizeScrollState(saved)
  if (!normalized) return true
  const signal = options.signal
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_RESTORE_TIMEOUT_MS
  if (paneName === 'detail' && isChatRoute(route) && normalized.type === 'chat') {
    return requestChatRestore(route, normalized, {
      signal,
      deadline: Date.now() + timeoutMs
    })
  }
  return restoreGenericPane(pane, normalized, { signal, timeoutMs })
}

export async function restoreScrollSnapshot({ listPane, detailPane, route, scroll, signal, timeoutMs = DEFAULT_RESTORE_TIMEOUT_MS }) {
  const normalized = normalizeScrollSnapshot(scroll)
  const tasks = []
  if (normalized.list) {
    tasks.push(restorePaneScroll(listPane, 'list', route, normalized.list, { signal, timeoutMs }))
  }
  if (normalized.detail) {
    tasks.push(restorePaneScroll(detailPane, 'detail', route, normalized.detail, { signal, timeoutMs }))
  }
  if (tasks.length === 0) return true
  const results = await Promise.all(tasks.map((task) => task.catch(() => false)))
  return results.every(Boolean)
}
