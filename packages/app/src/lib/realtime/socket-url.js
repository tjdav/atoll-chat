/**
 * Builds the Sockudo/Pusher WebSocket URL.
 *
 * The server-provided base URL may already include the `/app/<key>` path
 * (the Sockudo convention), so it is only appended when missing - otherwise
 * the path ends up duplicated and the socket cannot connect.
 *
 * @param {string} baseUrl e.g. ws://localhost:6001 or ws://host/app/key
 * @param {string | null | undefined} appKey
 */
export function buildSocketUrl(baseUrl, appKey) {
  const base = String(baseUrl ?? '').replace(/\/+$/, '')
  if (!base) return ''
  const appPath = appKey ? `/app/${encodeURIComponent(appKey)}` : ''
  const [origin, query] = base.split('?')
  const withPath = appPath && !origin.endsWith(appPath) ? `${origin}${appPath}` : origin
  const params = [query, 'protocol=7', 'client=atoll-web'].filter(Boolean).join('&')
  return `${withPath}?${params}`
}
