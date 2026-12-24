/**
 * Shared floating-surface controller (client spec §2.7).
 *
 * Every popover, dropdown, sheet, modal, tooltip, context menu, picker and
 * drawer goes through this controller: it owns positioning, motion, focus,
 * dismissal, backdrop and z-index. Components never implement their own
 * positioning CSS.
 */
import { arrow, autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'

/** Z-index tiers from the spec. */
export const FLOATING_TIERS = Object.freeze({
  tooltip: 100,
  dropdown: 200,
  popover: 300,
  autocomplete: 300,
  picker: 300,
  contextmenu: 400,
  drawer: 500,
  sheet: 600,
  modal: 700,
  toast: 800
})

/** Default placement per type. */
export const FLOATING_PLACEMENTS = Object.freeze({
  tooltip: 'top',
  dropdown: 'bottom-start',
  popover: 'bottom-start',
  autocomplete: 'bottom-start',
  picker: 'bottom-start',
  contextmenu: 'right-start',
  drawer: 'left',
  sheet: 'bottom',
  modal: 'center',
  toast: 'top'
})

/** Motion vocabulary per type (§2.7). */
export const FLOATING_MOTION = Object.freeze({
  tooltip: 'fade-in',
  dropdown: 'fade-scale-in',
  popover: 'fade-scale-in',
  autocomplete: 'fade-in',
  picker: 'slide-up',
  contextmenu: 'fade-scale-in',
  drawer: 'slide-left',
  sheet: 'slide-up',
  modal: 'fade-in',
  toast: 'slide-down'
})

/** Types that take focus, trap it, and render a backdrop. */
export const MODAL_TYPES = Object.freeze(new Set(['modal', 'sheet', 'drawer']))

/** Tooltips may coexist with another surface. */
export const isExclusive = (type) => type !== 'tooltip'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Determines which open surfaces must close when `type` opens.
 *
 * @param {string} type
 * @param {string[]} openTypes
 */
export function surfacesToClose(type, openTypes) {
  if (!isExclusive(type)) return []
  // Only one exclusive surface is ever visible: all others close.
  return openTypes.filter((open) => open !== type && isExclusive(open))
}

/**
 * Validates a floating type.
 *
 * @param {string} type
 */
export function assertFloatingType(type) {
  if (!Object.hasOwn(FLOATING_TIERS, type)) {
    throw new Error(`Unknown floating type '${type}'`)
  }
  return type
}

/**
 * @param {{ document?: Document, compute?: typeof computePosition,
 *   autoUpdate?: typeof autoUpdate }} [options]
 */
export function createFloatingController(options = {}) {
  const doc = options.document ?? globalThis.document
  const compute = options.compute ?? computePosition
  const trackAnchor = options.autoUpdate ?? autoUpdate
  // Shared configuration; per-surface open() params can override it.
  const config = {
    offset: options.offset ?? 8,
    padding: options.padding ?? 8,
    placements: options.placements ?? {},
    middleware: options.middleware ?? []
  }
  const surfaces = new Map()
  let nextId = 0

  const close = (id) => {
    const surface = surfaces.get(id)
    if (!surface) return false
    surfaces.delete(id)
    surface.cleanup?.()
    surface.element?.remove()
    surface.backdrop?.remove()
    surface.restoreFocus?.()
    try {
      surface.onClose?.()
    } catch {}
    return true
  }

  const closeAll = () => {
    for (const id of [...surfaces.keys()]) close(id)
  }

  const updatePosition = async (surface) => {
    const { type, reference, element, arrow: arrowElement } = surface
    // Modals, sheets and drawers are positioned by their own CSS (centered,
    // edge-docked, etc.); Floating UI anchoring would override that with
    // inline left/top coordinates and make sheets jump to their reference.
    if (!reference || MODAL_TYPES.has(type)) {
      element.dataset.placement = FLOATING_PLACEMENTS[type]
      return
    }
    const middleware = [
      offset(surface.offset ?? config.offset),
      flip(),
      shift({ padding: config.padding })
    ]
    if (arrowElement) middleware.push(arrow({ element: arrowElement }))
    middleware.push(...config.middleware, ...(surface.middleware ?? []))
    const result = await compute(reference, element, {
      placement: surface.placement ?? config.placements[type] ?? FLOATING_PLACEMENTS[type],
      middleware
    })
    element.style.position = 'fixed'
    element.style.left = `${result.x}px`
    element.style.top = `${result.y}px`
    element.dataset.placement = result.placement
    const arrowData = result.middlewareData?.arrow
    if (arrowElement && arrowData) {
      if (arrowData.x != null) arrowElement.style.left = `${arrowData.x}px`
      if (arrowData.y != null) arrowElement.style.top = `${arrowData.y}px`
      arrowElement.dataset.side = result.placement.split('-')[0]
    }
  }

  /**
   * Opens a floating surface.
   *
   * @param {string} type one of FLOATING_TIERS
   * @param {{ reference?: Element | null, content: string | Element, signal?: AbortSignal,
   *   placement?: string, onClose?: () => void, backdrop?: boolean,
   *   arrow?: Element | null, offset?: number, middleware?: any[] }} params
   */
  const open = async (type, params = {}) => {
    assertFloatingType(type)
    const {
      reference = null, content, signal, placement, onClose,
      arrow: arrowElement = null, offset: offsetValue, middleware
    } = params
    if (!content) throw new Error('Floating content is required')

    for (const openType of [...surfaces.values()].map((surface) => surface.type)) {
      if (surfacesToClose(type, [openType]).length) {
        for (const [id, surface] of surfaces) {
          if (isExclusive(surface.type)) close(id)
        }
      }
    }

    const id = `floating-${++nextId}`
    const element = typeof content === 'string'
      ? (() => {
          const wrapper = doc.createElement('div')
          wrapper.innerHTML = content
          // Plain text has no element child: surface the wrapper itself.
          return wrapper.firstElementChild ?? wrapper
        })()
      : content
    if (!element) throw new Error('Floating content is required')

    element.dataset.floatingType = type
    element.dataset.floatingId = id
    element.style.zIndex = String(FLOATING_TIERS[type])
    element.classList.add('floating-surface', `floating-${type}`, `floating-motion-${FLOATING_MOTION[type]}`)
    if (type === 'tooltip' && !element.hasAttribute('role')) element.setAttribute('role', 'tooltip')

    const modal = MODAL_TYPES.has(type)
    const backdrop = modal && params.backdrop !== false
      ? Object.assign(doc.createElement('div'), { className: 'floating-backdrop' })
      : null
    if (backdrop) {
      backdrop.dataset.floatingBackdrop = id
      backdrop.style.zIndex = String(FLOATING_TIERS[type] - 1)
    }

    const previousFocus = doc.activeElement
    // Surfaces may live inside a landmark (a rail tooltip inside its nav) so
    // assistive tech still finds them; fixed positioning keeps them anchored.
    const container = params.container ?? doc.body
    container.append(...[backdrop, element].filter(Boolean))

    const surface = {
      id,
      type,
      element,
      backdrop,
      reference,
      placement,
      arrow: arrowElement,
      offset: offsetValue,
      middleware,
      onClose,
      restoreFocus: () => previousFocus?.focus?.()
    }
    surfaces.set(id, surface)
    await updatePosition(surface)

    // Async content (emoji picker, sticker grid, lists) changes the size after
    // the first position: keep the surface anchored to its reference.
    const resizeObserver = !modal && typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => { void updatePosition(surface) })
      : null
    resizeObserver?.observe(element)
    // Reposition on scroll and viewport resize as well as content resize.
    const stopTracking = reference && !modal && typeof trackAnchor === 'function'
      ? trackAnchor(reference, element, () => { void updatePosition(surface) })
      : null

    if (modal) {
      const focusable = element.querySelector(FOCUSABLE)
      ;(focusable ?? element).focus?.()
      if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1')
    }

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(id)
        return
      }
      if (!modal || event.key !== 'Tab') return
      const items = [...element.querySelectorAll(FOCUSABLE)]
      if (items.length === 0) return
      const first = items[0]
      const last = items.at(-1)
      if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    doc.addEventListener('keydown', onKeyDown)

    const onPointerDown = (event) => {
      if (element.contains(event.target)) return
      if (reference?.contains?.(event.target)) return
      close(id)
    }
    doc.addEventListener('pointerdown', onPointerDown, true)

    const onBackdrop = () => close(id)
    backdrop?.addEventListener('click', onBackdrop)

    const onAbort = () => close(id)
    signal?.addEventListener?.('abort', onAbort, { once: true })

    surface.cleanup = () => {
      stopTracking?.()
      resizeObserver?.disconnect()
      doc.removeEventListener('keydown', onKeyDown)
      doc.removeEventListener('pointerdown', onPointerDown, true)
      backdrop?.removeEventListener('click', onBackdrop)
      signal?.removeEventListener?.('abort', onAbort)
    }

    return {
      id,
      element,
      close: () => close(id),
      update: () => updatePosition(surface)
    }
  }

  /**
   * Toggles a surface for the same type and reference: closes the open one,
   * otherwise opens a new one (resolving to null when it closed).
   */
  const toggle = async (type, params = {}) => {
    const reference = params.reference ?? null
    for (const surface of surfaces.values()) {
      if (surface.type === type && surface.reference === reference) {
        close(surface.id)
        return null
      }
    }
    return open(type, params)
  }

  return {
    open,
    toggle,
    close,
    closeAll,
    isOpen: (id) => surfaces.has(id),
    openSurfaces: () => [...surfaces.values()].map(({ id, type }) => ({ id, type }))
  }
}
