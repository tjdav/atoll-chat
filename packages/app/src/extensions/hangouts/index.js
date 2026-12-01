import { defineExtension } from '@atoll/extend'

/**
 * First-party Hangouts / Persistent Sessions extension (`core.hangouts`).
 */
export default defineExtension({
  id: 'core.hangouts',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Hangouts',
  permissions: ['storage'],
  list: {
    route: 'hangouts',
    title: 'Sessions',
    component: 'hangouts-list-view',
    scope: { roomId: 'string' }
  },
  detail: {
    route: 'hangout',
    title: 'Session',
    component: 'hangouts-full-view',
    surfaces: ['panel', 'overlay'],
    defaultSurface: 'panel',
    back: 'auto',
    scope: { roomId: 'string' }
  },
  overlays: [
    { route: 'hangout-create', title: 'New session', component: 'hangouts-create-modal', scope: { roomId: 'string' } }
  ],
  slots: [
    {
      slot: 'chat.roomBanner',
      component: 'hangouts-strip-banner',
      order: 20
    }
  ],
  sessions: [
    {
      type: 'voice',
      maxParticipants: 16,
      maxPerRoom: 3,
      heartbeatInterval: 30,
      metadata: {
        title: 'string',
        mode: 'voice|video'
      },
      signaling: {
        offer: { sdp: 'string' },
        answer: { sdp: 'string' },
        candidate: { candidate: 'string' }
      }
    }
  ]
})
