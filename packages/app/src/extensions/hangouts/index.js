import { defineExtension } from '@atoll/extend'

/**
 * First-party Hangouts / Persistent Sessions extension (`core.hangouts`).
 * Implements room-scoped persistent voice/video spaces per Client Spec §8.11 & Server Spec §5.26.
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
    defaultSurface: 'overlay',
    presentation: 'immersive',
    back: 'auto',
    scope: { roomId: 'string' }
  },
  overlays: [
    { route: 'hangouts-sheet', title: 'Sessions', component: 'hangouts-list-view', scope: { roomId: 'string' } },
    { route: 'hangout-create', title: 'New session', component: 'hangouts-create-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'hangout-delete', title: 'Close session', component: 'hangouts-close-modal', scope: { roomId: 'string', sessionId: 'string' }, chrome: 'self' }
  ],
  slots: [
    {
      slot: 'chat.headerActions',
      component: 'hangouts-header-action',
      order: 15
    },
    {
      slot: 'chat.roomBanner',
      component: 'hangouts-strip-banner',
      order: 20
    }
  ],
  sessions: [
    {
      type: 'voice',
      maxParticipants: 12,
      maxPerRoom: 10,
      heartbeatInterval: 15,
      metadata: {
        schema_version: 'number',
        name: 'string',
        icon: 'string',
        description: 'string'
      },
      signaling: {
        offer: { sdp: 'string' },
        answer: { sdp: 'string' },
        candidate: { candidate: 'string' }
      }
    }
  ]
})
