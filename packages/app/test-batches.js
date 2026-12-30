/**
 * Unit-test batches by domain (client spec §10.2).
 *
 * Every `tests/*.test.js` file must belong to exactly one batch; `check-batches`
 * enforces this. Playwright suites (`tests/app.spec.js`, `tests/e2e/`) are run by
 * `pnpm test` and `pnpm test:e2e` instead of a node batch.
 */
export const TEST_BATCHES = Object.freeze({
  foundation: Object.freeze([
    'tests/blob-cache.test.js',
    'tests/build-config.test.js',
    'tests/capabilities-plugin.test.js',
    'tests/contexts.test.js',
    'tests/core-engines.test.js',
    'tests/docs-links.test.js',
    'tests/host-runtime.test.js',
    'tests/i18n.test.js',
    'tests/join-scan.test.js',
    'tests/level2-plugins.test.js',
    'tests/plugin-order.test.js',
    'tests/preferences-persistence.test.js',
    'tests/qr.test.js',
    'tests/reconnect-tracker.test.js',
    'tests/router-overlay.test.js',
    'tests/screen-lock.test.js',
    'tests/settings-sections.test.js',
    'tests/socket-url.test.js',
    'tests/storage-curation-store.test.js',
    'tests/storage-migrations.test.js',
    'tests/storage-repos.test.js',
    'tests/storage-session.test.js',
    'tests/storage-web-driver.test.js',
    'tests/store-modules.test.js'
  ]),
  auth: Object.freeze([
    'tests/auth-client.test.js',
    'tests/device-link.test.js',
    'tests/blocked-plugin.test.js',
    'tests/security-wipe.test.js',
    'tests/identity-public-key.test.js',
    'tests/identity-rotation.test.js',
    'tests/join-admin.test.js',
    'tests/kt-plugin.test.js',
    'tests/oprf.test.js',
    'tests/rmk.test.js',
    'tests/safety-numbers.test.js',
    'tests/secure-store-web.test.js'
  ]),
  chat: Object.freeze([
    'tests/chat-local-messages.test.js',
    'tests/chat-room-key.test.js',
    'tests/chat-messages-sqlite.test.js',
    'tests/chat-rooms-sqlite.test.js',
    'tests/core-chat.test.js',
    'tests/message-envelope.test.js',
    'tests/read-state.test.js',
    'tests/member-filter.test.js',
    'tests/permissions.test.js',
    'tests/room-members.test.js',
    'tests/room-create.test.js',
    'tests/room-avatar.test.js',
    'tests/room-summary.test.js',
    'tests/session-events.test.js',
    'tests/session-heartbeat.test.js',
    'tests/open-external.test.js',
    'tests/call-audio-output.test.js',
    'tests/call-layout.test.js',
    'tests/call-speaking.test.js',
    'tests/turn-cache.test.js',
    'tests/invites.test.js',
    'tests/key-packages.test.js',
    'tests/thread-groups.test.js',
    'tests/slash-palette.test.js'
  ]),
  messaging: Object.freeze([
    'tests/corecrypto-engine.test.js',
    'tests/disappearing.test.js',
    'tests/divider.test.js',
    'tests/floating-controller.test.js',
    'tests/link-preview.test.js',
    'tests/markdown.test.js',
    'tests/mentions.test.js',
    'tests/messaging.test.js',
    'tests/outbox-plugin.test.js',
    'tests/pagination.test.js',
    'tests/stickers.test.js',
    'tests/typing.test.js',
    'tests/mls.test.js',
    'tests/multi-client-mls.test.js'
  ]),
  media: Object.freeze([
    'tests/attachments.test.js',
    'tests/media-pipeline.test.js',
    'tests/p2p-signaling.test.js',
    'tests/p2p-transfer.test.js',
    'tests/voice-recorder.test.js',
    'tests/webrtc-media.test.js'
  ]),
  comms: Object.freeze([
    'tests/call-key-exchange.test.js',
    'tests/comms.test.js',
    'tests/session-signaling.test.js',
    'tests/signaling.test.js',
    'tests/notifications.test.js',
    'tests/push-transport.test.js',
    'tests/realtime-profile-crypto.test.js'
  ]),
  settings: Object.freeze([
    'tests/settings.test.js',
    'tests/settings-profile-instance.test.js'
  ]),
  platform: Object.freeze([
    'tests/deep-link.test.js',
    'tests/deploy-config.test.js',
    'tests/level1-plugins.test.js',
    'tests/lifecycle.test.js',
    'tests/background-clock.test.js',
    'tests/native-capabilities.test.js',
    'tests/native-config.test.js',
    'tests/release-versioning.test.js',
    'tests/rtl-logical.test.js',
    'tests/storage-native-drivers.test.js'
  ]),
  bot: Object.freeze([
    'tests/bot-crypto.test.js',
    'tests/bot-client-core.test.js'
  ]),
  extensions: Object.freeze([
    'tests/curation-extensions.test.js',
    'tests/extensions.test.js',
    'tests/first-party-extensions.test.js'
  ])
})
