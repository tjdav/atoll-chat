import { defineExtension } from '@atoll/extend'

/**
 * Operator console extension (`dev.atoll.recipes.operator-console`).
 * A normal extension (not a core plugin) visible only to users bound as
 * operators of at least one bot. Queue APIs come from the safe bot helper
 * facade exposed to standard extensions.
 */
export default defineExtension({
  id: 'dev.atoll.recipes.operator-console',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Operator',
  permissions: ['storage'],
  rail: {
    icon: { name: 'headphones-round' },
    order: 200,
    mobile: { placement: 'more' },
    visible: (ctx) => Array.isArray(ctx.state?.operatorBots) && ctx.state.operatorBots.length > 0
  },
  list: {
    route: 'operator-console',
    title: 'Operator console',
    component: 'x-operator-console-list'
  },
  detail: {
    route: 'operator-console-request',
    title: 'Operator request',
    component: 'x-operator-console-detail',
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto'
  },
  settings: [
    { key: 'lastBot', type: 'text', scope: 'user', label: 'Last viewed bot', hidden: true }
  ],
  async onRegister (ctx) {
    if (!ctx?.bot?.listOperatorBots) return
    try {
      const payload = await ctx.bot.listOperatorBots()
      const bots = Array.isArray(payload) ? payload : (payload?.bots ?? [])
      ctx.state.operatorBots = bots
    } catch {
      ctx.state.operatorBots = []
    }
  }
})
