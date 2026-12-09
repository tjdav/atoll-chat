/** Extracts path and query params from an `atoll://` custom scheme URL. */
export function parseScheme(urlString) {
  const match = String(urlString ?? '').match(/^atoll:\/\/([^?#]*)(?:\?([^#]*))?/)
  if (!match) return null
  const path = match[1].replace(/^app\/?/, '')
  return {
    path: `/${path}`,
    params: Object.fromEntries(new URLSearchParams(match[2] ?? ''))
  }
}
