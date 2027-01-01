import { defineExtension } from '@atoll/extend'

/**
 * First-party Bots / Capsules extension (`core.bots`). Lists owned Capsules and
 * bot inbox threads and shows safe bot/capsule metadata.
 */
export default defineExtension({
  id: 'core.bots',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Apps',
  permissions: ['storage'],
  rail: {
    icon: { name: 'sparkles' },
    order: 80,
    mobile: { placement: 'more' }
  },
  list: {
    route: 'bots',
    title: 'Apps',
    component: 'bots-list-view'
  },
  detail: {
    route: 'bot-detail',
    title: 'App',
    component: 'bots-detail-view',
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto'
  },
  overlays: [
    { route: 'app-builder', title: 'New app', component: 'bots-app-builder', chrome: 'self' },
    { route: 'bots-builder', title: 'Update app', component: 'bots-builder-modal' },
    { route: 'bots-room-grants', title: 'Room apps', component: 'bots-room-grants-modal' },
    { route: 'bot-ui-preview', title: 'App preview', component: 'bots-capsule-preview-modal' },
    { route: 'capsule-surfaces', title: 'App panels', component: 'bots-capsule-surfaces-modal' }
  ]
})
