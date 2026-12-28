/**
 * Detects a lazy chunk/module load failure caused by a page loaded before a
 * deployment and performs at most one guarded reload per browser tab.
 *
 * Recovery codes and passwords are never persisted anywhere by this helper.
 */
export const STALE_BUILD_RELOAD_KEY = 'atoll_stale_build_reload'

const STALE_CHUNK_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /failed to load module script.*mime type/i,
  /disallowed mime type/i,
  /mime type.*text\/html/i,
  /unable to preload css/i,
  /loading chunk [^ ]* failed/i,
  /chunkloaderror/i
]

const STALE_NOTICE_TEXT = Object.freeze({
  en: {
    message: 'This page was updated. Reload to continue.',
    action: 'Reload'
  },
  fr: {
    message: 'Cette page a été mise à jour. Rechargez-la pour continuer.',
    action: 'Recharger'
  }
})

export function isStaleChunkError(err) {
  if (!err) return false
  const name = String(err.name ?? '')
  if (name === 'ChunkLoadError') return true
  const message = String(err.message ?? err.reason?.message ?? err)
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message))
}

export function clearStaleBuildReloadGuard(storage = globalThis.sessionStorage) {
  try {
    storage?.removeItem?.(STALE_BUILD_RELOAD_KEY)
  } catch {}
}

function claimReload(storage) {
  try {
    if (storage?.getItem?.(STALE_BUILD_RELOAD_KEY)) return false
    storage?.setItem?.(STALE_BUILD_RELOAD_KEY, '1')
    return true
  } catch {
    return false
  }
}

/**
 * @returns {'not-stale' | 'reloading' | 'reload-required'}
 */
export function handleStaleChunkError(err, options = {}) {
  if (!isStaleChunkError(err)) return 'not-stale'
  const scope = options.scope ?? globalThis
  const storage = options.storage ?? scope.sessionStorage
  const location = options.location ?? scope.location
  if (!claimReload(storage)) return 'reload-required'
  if (typeof location?.reload === 'function') {
    location.reload()
    return 'reloading'
  }
  return 'reload-required'
}

export function showStaleBuildNotice(scope = globalThis) {
  const document = scope.document
  if (!document || document.querySelector?.('[data-atoll-stale-build-notice]')) return
  const lang = String(document.documentElement?.lang ?? scope.navigator?.language ?? 'en')
  const strings = STALE_NOTICE_TEXT[lang.toLowerCase().startsWith('fr') ? 'fr' : 'en']

  const notice = document.createElement('div')
  notice.dataset.atollStaleBuildNotice = ''
  notice.setAttribute('role', 'alert')
  notice.style.cssText = [
    'position:fixed',
    'left:50%',
    'bottom:24px',
    'transform:translateX(-50%)',
    'z-index:2147483647',
    'display:flex',
    'align-items:center',
    'gap:12px',
    'max-width:calc(100vw - 32px)',
    'padding:12px 16px',
    'border-radius:10px',
    'background:#1f2933',
    'color:#fff',
    'font:14px/1.4 system-ui,sans-serif',
    'box-shadow:0 8px 24px rgba(0,0,0,.35)'
  ].join(';')

  const text = document.createElement('span')
  text.textContent = strings.message
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = strings.action
  button.style.cssText = 'padding:6px 10px;border:0;border-radius:6px;background:#4dd0c4;color:#102a2a;font-weight:600;cursor:pointer'
  button.addEventListener('click', () => scope.location?.reload?.())
  notice.append(text, button)
  ;(document.body ?? document.documentElement)?.appendChild?.(notice)
}

export function installStaleBuildHandling(options = {}) {
  const scope = options.scope ?? globalThis
  if (scope.__atollStaleBuildHandled) return false
  scope.__atollStaleBuildHandled = true

  const handle = (err) => {
    const result = handleStaleChunkError(err, { scope })
    if (result === 'reload-required') showStaleBuildNotice(scope)
    return result !== 'not-stale'
  }

  scope.addEventListener?.('unhandledrejection', (event) => {
    if (handle(event?.reason)) event.preventDefault?.()
  })
  scope.addEventListener?.('coralite:plugin-init-error', (event) => {
    if (handle(event?.detail?.error ?? event?.detail)) event.preventDefault?.()
  })
  scope.addEventListener?.('error', (event) => {
    if (isStaleChunkError(event?.error ?? event?.message)) {
      handle(event?.error ?? event?.message)
    }
  })
  return true
}
