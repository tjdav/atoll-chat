/**
 * Floating Capsule surface layout helpers: persisted positions, viewport
 * clamping, and focus-trap navigation for dialog surfaces.
 */

export function surfacePositionPreferenceKey ({ roomId = '', botId = '', surfaceId = '' } = {}) {
  return `capsule:layout:${roomId}:${botId}:${surfaceId}`
}

export function normalizeSurfacePosition (value) {
  if (!value || typeof value !== 'object') return null
  const left = Number(value.left ?? value.x)
  const top = Number(value.top ?? value.y)
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null
  return { left: Math.round(left), top: Math.round(top) }
}

export function clampSurfacePosition (
  position,
  { width = 420, height = 320, viewportWidth = 1280, viewportHeight = 800 } = {}
) {
  const raw = normalizeSurfacePosition(position) ?? { left: 0, top: 0 }
  const maxLeft = Math.max(0, Number(viewportWidth) - Math.min(Number(width) || 0, Number(viewportWidth)))
  const maxTop = Math.max(0, Number(viewportHeight) - Math.min(Number(height) || 0, Number(viewportHeight)))
  return {
    left: Math.min(maxLeft, Math.max(0, raw.left)),
    top: Math.min(maxTop, Math.max(0, raw.top))
  }
}

export const DIALOG_SURFACE_KINDS = Object.freeze(['modal', 'sheet', 'floating', 'popover'])

export const SURFACE_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

export function nextFocusTarget (items = [], { currentIndex = -1, backwards = false } = {}) {
  const list = Array.isArray(items) ? items : []
  if (list.length === 0) return -1
  if (currentIndex < 0 || currentIndex >= list.length) {
    return backwards ? list.length - 1 : 0
  }
  return (currentIndex + (backwards ? list.length - 1 : 1)) % list.length
}
