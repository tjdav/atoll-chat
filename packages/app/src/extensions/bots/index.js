import { defineExtension } from '@atoll/extend'

/**
 * First-party Bots / Capsules extension (`core.bots`). Lists owned Capsules and
 * bot inbox threads and shows safe bot/capsule metadata.
 */
export default defineExtension({
  id: 'core.bots',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Bots',
  permissions: ['storage'],
  rail: {
    icon: { name: 'settings' },
    order: 80,
    mobile: { placement: 'more' }
  },
  list: {
    route: 'bots',
    title: 'Bots',
    component: 'bots-list-view'
  },
  detail: {
    route: 'bot-detail',
    title: 'Bot',
    component: 'bots-detail-view',
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto'
  },
  overlays: [
    { route: 'bots-builder', title: 'Capsule builder', component: 'bots-builder-modal', chrome: 'self' },
    { route: 'bots-room-grants', title: 'Room bots', component: 'bots-room-grants-modal', chrome: 'self' },
    { route: 'bot-ui-preview', title: 'Capsule preview', component: 'bots-capsule-preview-modal', chrome: 'self' },
    { route: 'capsule-surfaces', title: 'Capsule surfaces', component: 'bots-capsule-surfaces-modal', chrome: 'self' }
  ]
})
