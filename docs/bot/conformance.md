# Bot Platform Conformance Matrix

This matrix maps the implemented platform surface to code and tests. It is intentionally honest
about gaps that remain open; rejected/reserved features stay in
[`../specs/bot-gap-register.md`](../specs/bot-gap-register.md) and are not implemented.

## Server and shared contracts

| Area | Implementation | Primary tests |
| --- | --- | --- |
| Capsule lifecycle, immutable versions, builder mediation | `server/src/bot/capsules.rs`, `bobtail-engine`, `server/crates/bot-proto` | `bot_m1_core`, `bot_m1_engine`, `bot_m1_engine_telemetry`, `bot_m5_e2e`, `bot_m5_operator_e2e` |
| Keys, KT, provisioning, rotation | `server/src/bot/auth.rs`, `capsules.rs`, `server/src/key_transparency/` | `bot_m1_core`, `bot_m1_ops`, `bot_m2_runtime`, `bot_m5_e2e` |
| Grants, roles, reapproval, MLS triggers | `server/src/bot/grants.rs`, `server/src/routes/bot_grants.rs` | `bot_m1_ops`, `bot_m5_lifecycle_cascades`, `bot_m5_upgrade_e2e` |
| State scopes, CAS, transactions, TTL, migrations | `server/src/bot/state.rs`, `bot-runtime/src/engine.rs` | `bot_m1_features`, `bot_m5_upgrade_e2e`, `bot_m5_ops_maintenance` |
| Settings scopes and encryption boundaries | `server/src/bot/settings.rs`, `server/src/routes/bot_user.rs` | `bot_m1_features`, `bot_m5_e2e`, client settings tests |
| Commands, durable events, runtime results | `server/src/bot/commands.rs`, `events.rs`, `failures.rs`, `bot-runtime` | `bot_m1_core`, `bot_m2_runtime`, `bot_m5_e2e`, `bot_m5_runtime_failures` |
| Room messages, attachments, reactions, edits/deletes | `server/src/bot/messages.rs`, `attachments.rs`, `bot-runtime/src/runtime_host.rs` | `bot_m1_social`, `bot_m5_post_attachment`, `bot_m5_history_filters` |
| Surfaces, overlays, sequences, expiry | `server/src/bot/surfaces.rs`, client `surface-state.js` | server surface tests, `bot-surface-state`, `bot-surface-layout`, `bot-capsule-surfaces` |
| Publisher keys and encrypted room messaging | `server/src/bot/messages.rs`, `packages/app/src/lib/bot/publisher-keys.js` | `bot_m1_social`, `bot-publisher-keys`, `bot-publisher-key-lifecycle`, `bot-message-rendering` |
| Assets, bindings, key-wrap rotation, `atoll://` | `server/src/bot/assets.rs`, client `lib/bot/assets.js`, `capsule-host.js` | `bot_m1_social`, `bot-capsule-assets`, `bot-asset-management`, `capsule-action-asset-bridge` |
| Sessions and session-scoped state/surfaces/assets | `server/src/bot/sessions.rs`, `sessions.rs` service | `bot_m5_manage_sessions`, `bot-session-scope-ux` |
| Operator queue, console, timeout/first-wins | `server/src/bot/operators.rs`, `packages/app/src/extensions/operator-console/` | `bot_m1_ops`, `bot_m5_operator_e2e`, `bot-operator-client`, `operator-console-extension` |
| Inbox/DMs, opt-in, block/mute, notifications | `server/src/bot/messages.rs`, client `bot-plugin.js` | `bot_m1_social`, `bot-preferences`, `bot-inbox-notifications`, `bot-command-inbox-flows` |
| Webhooks, proxy, LLM proxy, ledger, acks, timers | `server/src/bot/{webhooks,proxy,ledger,acks,timers}.rs` | `bot_m1_ops`, `bot_m1_engine_telemetry`, `bot_m5_runtime_failures`, `bot_m5_ops_maintenance` |
| Cleanup, cascades, GDPR, quota/config | `server/src/cleanup/bots.rs`, `server/src/bot/cascade.rs`, `config.rs`, `gdpr.rs` | `bot_m5_lifecycle_cascades`, `gdpr`, `gdpr_identity`, `bot_config`, `backup_restore` |
| OpenAPI contract | `server/src/openapi.rs`, `docs/openapi.json` | `openapi_generation`, `contract_test` |

## Client surface and lifecycle

| Area | Implementation | Primary tests |
| --- | --- | --- |
| Crypto helpers and user keys | `packages/app/src/lib/bot/{crypto,user-keys,settings-form,publisher-keys}.js` | `bot-crypto`, `bot-crypto-flows`, `bot-user-keys`, `bot-settings-form` |
| Builder and capsule management UI | `packages/app/src/extensions/bots/components/bots-builder-modal.html`, `bots-detail-view.html`, `lib/bot/capsule-manage.js` | `bot-builder-model`, `bot-capsule-manage`, `bot-management-models` |
| Room owner/admin grants, surfaces, settings | `bots-room-grants-modal.html`, `bots-capsule-surfaces-modal.html` | `bot-capsule-surfaces`, `bot-scoped-settings`, `bot-session-scope-ux` |
| Surface host, shell docking and state/action bridge | `components/bot/capsule-host.html`, `capsule-surface-host.html`, `components/shell/{surface-host,slot-host}.html`, `lib/bot/{capsule-host,capsule-bridge,surface-state,capsule-surface-session}.js` | `capsule-ui-validation`, `capsule-action-asset-bridge`, `bot-surface-state`, `bot-surface-layout`, `bot-surface-docking` |
| Published bot messages and member polish | `chat-plugin.js`, `chat-thread-view.html`, `chat-room-members-modal.html`, `lib/chat/room-members.js` | `bot-message-rendering`, `bot-member-header-polish`, `room-members` |
| Slash commands, results, local messages, inbox | `lib/bot/{slash-commands,flows,command-result}.js`, `bots-detail-view.html` | `bot-slash`, `bot-command-result`, `bot-command-inbox-flows`, `bot-inbox-notifications` |
| Publisher key publication | `plugins/{bot,chat}-plugin.js` | `bot-publisher-keys`, `bot-publisher-key-lifecycle` |
| Sync hints and surfaces refresh | `sync-plugin.js`, `bot-plugin.js`, `bots-capsule-surfaces-modal.html` | `bot-sync-events`, `bot-surface-state` |

## Open gaps (not yet complete)

- Full modal/floating/sheet/popover mobile/a11y behavior E2E coverage; embedded `rail`/`list`/`detail`
  docked surfaces and `slot` surfaces have browser coverage.
- Live-server browser E2E traversal crossing builder, runtime and engine from the UI remains
  future work; builder, grants, generated surface mounting, inbox preferences, asset binding and
  operator console response/decrypt flows have mocked app-suite coverage in
  `packages/app/tests/bot-platform.spec.js` and `packages/app/tests/bot-operator-console.spec.js`.
- Expansive security/abuse, backup/restore/delete, limits/load and browser accessibility matrices
  beyond the existing server tests and focused client suites.

Reserved/deferred features remain out of scope: public Capsule gallery/publishing, machine-owner
API tokens, `device`/`thread` scopes, room-less Capsules, operator assignment/escalation/
multi-response, delta surface patches, advanced localization, and reserved primitives.
