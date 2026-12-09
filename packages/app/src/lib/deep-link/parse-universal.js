/** Extracts path and query params from an http(s) URL. */
export function parseUniversal(urlString, base = 'https://local') {
  try {
    const url = new URL(urlString, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return { path: url.pathname, params: Object.fromEntries(url.searchParams) }
  } catch {
    return null
  }
}
