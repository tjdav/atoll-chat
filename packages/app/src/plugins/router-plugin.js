import { definePlugin } from 'coralite'

/** Level 1, position 8 — canonical structured query-param router (?rail=&list=&detail=&overlay=&id=). */
export default definePlugin({
  name: 'router',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      pathname: () => '/',
      getRoute: () => ({ rail: 'core.chat', list: null, detail: null, overlay: null, id: null, params: {} }),
      getActiveRail: () => 'core.chat'
    })
  },
  client: {
    context: (_pluginContext) => {
      const RESERVED_KEYS = new Set(['rail', 'list', 'detail', 'overlay', 'id'])
      const listeners = new Set()

      const parseSearch = (search = '') => {
        const sp = new URLSearchParams(search)
        const params = {}
        for (const [k, v] of sp.entries()) {
          if (!RESERVED_KEYS.has(k)) params[k] = v
        }
        return {
          rail: sp.get('rail') || 'core.chat',
          list: sp.get('list') || null,
          detail: sp.get('detail') || null,
          overlay: sp.get('overlay') || null,
          id: sp.get('id') || null,
          params
        }
      }

      const buildSearch = (route) => {
        const sp = new URLSearchParams()
        if (route.rail) sp.set('rail', route.rail)
        if (route.list) sp.set('list', route.list)
        if (route.detail) sp.set('detail', route.detail)
        if (route.overlay) sp.set('overlay', route.overlay)
        if (route.id) sp.set('id', route.id)
        if (route.params && typeof route.params === 'object') {
          for (const [k, v] of Object.entries(route.params)) {
            if (v !== undefined && v !== null && !RESERVED_KEYS.has(k)) {
              sp.set(k, String(v))
            }
          }
        }
        const str = sp.toString()
        return str ? `?${str}` : ''
      }

      let current = typeof globalThis.location !== 'undefined'
        ? parseSearch(globalThis.location.search)
        : parseSearch('')

      const notify = () => {
        const snapshot = { ...current, params: { ...current.params } }
        for (const cb of listeners) cb(snapshot)
      }

      if (typeof globalThis.addEventListener === 'function') {
        globalThis.addEventListener('popstate', () => {
          current = parseSearch(globalThis.location?.search ?? '')
          notify()
        })
      }

      // The route an overlay was presented from: dismissing restores it,
      // since present() may replace id and params.
      let presentedFrom = null

      const commit = (nextRoute, replace = false) => {
        current = {
          rail: nextRoute.rail ?? current.rail ?? 'core.chat',
          list: nextRoute.list !== undefined ? nextRoute.list : null,
          detail: nextRoute.detail !== undefined ? nextRoute.detail : null,
          overlay: nextRoute.overlay !== undefined ? nextRoute.overlay : null,
          id: nextRoute.id !== undefined ? nextRoute.id : null,
          params: nextRoute.params ? { ...nextRoute.params } : {}
        }
        if (typeof globalThis.history !== 'undefined' && typeof globalThis.location !== 'undefined') {
          const url = `${globalThis.location.pathname}${buildSearch(current)}`
          if (replace) {
            globalThis.history.replaceState({}, '', url)
          } else {
            globalThis.history.pushState({}, '', url)
          }
        }
        notify()
      }

      return (_instanceContext) => ({
        pathname: () => globalThis.location?.pathname ?? '/',
        getRoute: () => ({ ...current, params: { ...current.params } }),
        getActiveRail: () => current.rail,

        navigate: (target, options = {}) => {
          if (typeof target === 'string') {
            if (target.startsWith('?')) {
              commit(parseSearch(target), Boolean(options.replace))
              return
            }
            if (typeof globalThis.history !== 'undefined') {
              globalThis.history.pushState({}, '', target)
            }
            const qIdx = target.indexOf('?')
            current = parseSearch(qIdx >= 0 ? target.slice(qIdx) : '')
            notify()
            return
          }
          if (target && typeof target === 'object') {
            commit(target, Boolean(target.replace ?? options.replace))
          }
        },

        back: () => {
          if (typeof globalThis.history !== 'undefined') {
            globalThis.history.back()
          }
        },

        present: (opts) => {
          if (!current.overlay) presentedFrom = { ...current, params: { ...current.params } }
          const overlay = typeof opts === 'string' ? opts : opts?.route ?? null
          const id = typeof opts === 'object' && opts !== null ? (opts.id ?? current.id) : current.id
          const params = typeof opts === 'object' && opts !== null && opts.params
            ? { ...current.params, ...opts.params }
            : current.params
          const replace = typeof opts === 'object' && opts !== null && Boolean(opts.replace)
          commit({ ...current, overlay, id, params }, replace)
        },

        dismiss: (options = {}) => {
          if (current.overlay) {
            const base = presentedFrom ?? current
            presentedFrom = null
            commit({ ...base, overlay: null }, Boolean(options.replace))
          } else if (typeof globalThis.history !== 'undefined') {
            globalThis.history.back()
          }
        },

        subscribe: (callback, signal) => {
          listeners.add(callback)
          const unsub = () => listeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        }
      })
    }
  }
})
