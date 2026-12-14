import { definePlugin } from 'coralite'

/** Level 1, position 12 — V2-69 TURN credentials, shared by calls and P2P. */
export default definePlugin({
  name: 'turn',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      credentials: async () => null
    })
  },
  client: {
    context: async (pluginContext) => {
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const { turnCacheValid } = await import('../lib/calls/turn-cache.js')
      let cached = null
      return (instanceContext) => ({
        credentials: async (forceRefresh = false) => {
          if (cached && !forceRefresh && turnCacheValid(cached)) return cached
          const token = getSessionToken()
          const response = await fetch('/api/v1/calls/turn-credentials', {
            method: 'POST',
            headers: token ? { authorization: `Bearer ${token}` } : {}
          })
          if (!response.ok) throw new Error('TURN credentials unavailable')
          const body = await response.json()
          // Contract: { urls: string[], username, credential, ttl }
          cached = {
            urls: body.urls ?? [],
            username: body.username,
            credential: body.credential,
            ttl: body.ttl,
            fetchedAt: Date.now()
          }
          return cached
        }
      })
    }
  }
})
