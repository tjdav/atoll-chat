import { defineExtension } from '@atoll/extend'

/**
 * First-party Calls extension (`core.calls`).
 */
export default defineExtension({
  id: 'core.calls',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Calls',
  permissions: ['storage'],
  rail: {
    icon: { name: 'phone' },
    order: 50,
    mobile: { placement: 'more' }
  },
  list: {
    route: 'calls',
    title: 'Calls',
    component: 'calls-history'
  },
  detail: {
    route: 'call',
    title: 'Call',
    component: 'calls-in-call',
    surfaces: ['panel', 'overlay'],
    defaultSurface: 'panel',
    back: 'auto',
    scope: { roomId: 'string' }
  },
  overlays: [
    { route: 'call-pre', title: 'Start call', component: 'calls-pre-call', scope: { roomId: 'string' } },
    { route: 'call-incoming', title: 'Incoming call', component: 'calls-incoming', scope: { roomId: 'string' } }
  ],
  slots: [
    {
      slot: 'chat.roomBanner',
      component: 'calls-pip',
      order: 10,
      visible: (ctx) => Boolean(ctx.call?.active?.())
    }
  ],
  emits: [
    { event: 'calls:started', schema: { roomId: 'string', callId: 'string', mode: 'voice|video' } },
    { event: 'calls:ended', schema: { roomId: 'string', callId: 'string' } }
  ]
})
