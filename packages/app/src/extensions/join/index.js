import { defineExtension } from '@atoll/extend'

/**
 * First-party Join extension (`core.join`).
 */
export default defineExtension({
  id: 'core.join',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Join',
  permissions: [],
  detail: {
    route: 'join',
    title: 'Join room',
    component: 'join-room-view',
    surfaces: ['panel', 'overlay'],
    defaultSurface: 'overlay',
    back: 'auto'
  }
})
