const VIEWER_TAGS = [
  'media-viewer-panel',
  'curation-media-viewer',
  'curation-document-detail',
  'ui-panel',
  'util-empty-state',
  'ui-spinner'
]

let started = false

/** Warm the viewer component definitions when a media tile becomes visible. */
export function preloadMediaViewer() {
  if (started) return
  started = true
  const load = globalThis.__coralite__?.dom?.loadComponent
  if (typeof load !== 'function') return
  for (const tag of VIEWER_TAGS) {
    if (globalThis.customElements?.get?.(tag)) continue
    void Promise.resolve(load(tag)).catch(() => {})
  }
  void import('./video-stream.js')
    .then(({ prewarmVideoStream }) => prewarmVideoStream())
    .catch(() => {})
}
