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
| Bot MLS content membership, pending targets, content cursor/events | `server/src/bot/mls.rs`, `server/src/routes/bot_mls.rs`, `rooms.rs`, `welcomes.rs`, `key_packages.rs`, `bot-runtime/src/mls.rs` | `bot_mls_server`, `bot_mls_runtime`, `bot_m1_ops`, `bot_m5_history_filters`, `migration_schema` |
| State scopes, CAS, transactions, TTL, migrations | `server/src/bot/state.rs`, `bot-runtime/src/engine.rs` | `bot_m1_features`, `bot_m5_upgrade_e2e`, `bot_m5_ops_maintenance`, `bot_m5_security_limits` |
| Settings scopes and encryption boundaries | `server/src/bot/settings.rs`, `server/src/routes/bot_user.rs` | `bot_m1_features`, `bot_m5_e2e`, client settings tests |
| Commands, durable events, runtime results | `server/src/bot/commands.rs`, `events.rs`, `failures.rs`, `bot-runtime` | `bot_m1_core`, `bot_m2_runtime`, `bot_m5_e2e`, `bot_m5_runtime_failures`, `bot_m5_command_concurrency` |
| Room messages, attachments, reactions, edits/deletes | `server/src/bot/messages.rs`, `attachments.rs`, `bot-runtime/src/runtime_host.rs` | `bot_m1_social`, `bot_m5_post_attachment`, `bot_m5_history_filters` |
| `watch-pattern` content triggers and `keyword-alert` recipe | `server/crates/bot-runtime/src/{watch,engine}.rs`, `bobtail-engine/recipes/keyword-alert.json` | `bot_mls_runtime` (live MLS decrypt→match→reply→revoke), `bot-platform-live.spec.js` (browser CoreCrypto MLS grant→join→reply→revoke), `bobtail-engine` unit/integration, `bot-runtime` watch tests |
| Surfaces, overlays, sequences, expiry | `server/src/bot/surfaces.rs`, client `surface-state.js` | server surface tests, `bot-surface-state`, `bot-surface-layout`, `bot-capsule-surfaces` |
| Publisher keys and encrypted room messaging | `server/src/bot/messages.rs`, `packages/app/src/lib/bot/publisher-keys.js` | `bot_m1_social`, `bot-publisher-keys`, `bot-publisher-key-lifecycle`, `bot-message-rendering` |
| Assets, bindings, key-wrap rotation, `atoll://` | `server/src/bot/assets.rs`, client `lib/bot/assets.js`, `capsule-host.js` | `bot_m1_social`, `bot-capsule-assets`, `bot-asset-management`, `capsule-action-asset-bridge` |
| Sessions and session-scoped state/surfaces/assets | `server/src/bot/sessions.rs`, `sessions.rs` service | `bot_m5_manage_sessions`, `bot-session-scope-ux` |
| Operator queue, console, timeout/first-wins | `server/src/bot/operators.rs`, `packages/app/src/extensions/operator-console/` | `bot_m1_ops`, `bot_m5_operator_e2e`, `bot-operator-client`, `operator-console-extension` |
| Inbox/DMs, opt-in, block/mute, notifications | `server/src/bot/messages.rs`, client `bot-plugin.js` | `bot_m1_social`, `bot-preferences`, `bot-inbox-notifications`, `bot-command-inbox-flows` |
| Webhooks, proxy, LLM proxy, ledger, acks, timers | `server/src/bot/{webhooks,proxy,ledger,acks,timers}.rs` | `bot_m1_ops`, `bot_m1_engine_telemetry`, `bot_m5_runtime_failures`, `bot_m5_ops_maintenance` |
| Cleanup, cascades, GDPR, quota/config | `server/src/cleanup/bots.rs`, `server/src/bot/cascade.rs`, `config.rs`, `gdpr.rs` | `bot_m5_lifecycle_cascades`, `gdpr`, `gdpr_identity`, `bot_config`, `backup_restore` |
| Bot backup and restore | `server/src/backup/`, bot platform migrations and encrypted tables | `bot_m5_backup_restore` |
| Abuse boundaries and resource quotas | `server/src/routes/bot_*`, `server/src/bot/{commands,state,timers,auth}.rs` | `bot_m5_security_limits` |
| OpenAPI contract | `server/src/openapi.rs`, `docs/openapi.json` | `openapi_generation`, `contract_test` |

## Client surface and lifecycle

| Area | Implementation | Primary tests |
| --- | --- | --- |
| Crypto helpers and user keys | `packages/app/src/lib/bot/{crypto,user-keys,settings-form,publisher-keys}.js` | `bot-crypto`, `bot-crypto-flows`, `bot-user-keys`, `bot-settings-form` |
| Builder and capsule management UI | `packages/app/src/extensions/bots/components/bots-builder-modal.html`, `bots-detail-view.html`, `lib/bot/capsule-manage.js` | `bot-builder-model`, `bot-capsule-manage`, `bot-management-models` |
| Room owner/admin grants, surfaces, settings | `bots-room-grants-modal.html`, `bots-capsule-surfaces-modal.html` | `bot-capsule-surfaces`, `bot-scoped-settings`, `bot-session-scope-ux` |
| Surface host, shell docking and state/action bridge | `components/bot/capsule-host.html`, `capsule-surface-host.html`, `components/shell/{surface-host,slot-host}.html`, `lib/bot/{capsule-host,capsule-bridge,capsule-primitives,surface-state,capsule-surface-session}.js` | `capsule-ui-validation`, `capsule-action-asset-bridge`, `bot-surface-state`, `bot-surface-layout`, `bot-surface-docking` |
| CoreCrypto MLS client, bot-target adds/removes, grant sync | `packages/app/src/lib/crypto/{mls-sync,corecrypto-engine}.js`, `lib/bot/grant-mls-sync.js`, `plugins/{crypto,bot}-plugin.js` | `corecrypto-engine`, `multi-client-mls`, `key-packages`, `grant-mls-sync`, `core-engines` |
| Published bot messages and member polish | `chat-plugin.js`, `chat-thread-view.html`, `chat-room-members-modal.html`, `lib/chat/room-members.js` | `bot-message-rendering`, `bot-member-header-polish`, `room-members` |
| Slash commands, results, local messages, inbox | `lib/bot/{slash-commands,flows,command-result}.js`, `bots-detail-view.html` | `bot-slash`, `bot-command-result`, `bot-command-inbox-flows`, `bot-inbox-notifications` |
| Publisher key publication | `plugins/{bot,chat}-plugin.js` | `bot-publisher-keys`, `bot-publisher-key-lifecycle` |
| Sync hints and surfaces refresh | `sync-plugin.js`, `bot-plugin.js`, `bots-capsule-surfaces-modal.html` | `bot-sync-events`, `bot-surface-state` |
| Live builder, runtime, engine and MLS content browser flows | `scripts/start-e2e-server.sh`, `tests/e2e/global-setup.js`, `bots-builder-modal.html`, `bots-room-grants-modal.html` | `tests/e2e/bot-platform-live.spec.js` (opt-in `ATOLL_E2E_BOTS=1`; Magic 8-Ball surface flow + `keyword-alert` MLS grant/reply/revoke) |

## Open gaps (not yet complete)

- Long-running soak/multi-node stress benchmarks beyond the deterministic engine burst
  (`load_stress`), command ingestion burst/idempotency (`bot_m5_load_stress`), malformed-input
  fuzz suite (`fuzz_robustness`), and focused `bot_m5_security_limits` /
  `bot_m5_command_concurrency` checks remain outside the default CI budget. The engine fuzz suite
  also covers adversarial UI markup attribute/tag hardening. Bot-specific backup/restore coverage
  lives in `bot_m5_backup_restore`; delete cascades live in `bot_m5_lifecycle_cascades`. Bot
  management screens and surface hosts have desktop/tablet/mobile axe audits in the app suite; the
  live browser flow does not yet run a separate axe audit.

Reserved/deferred features remain out of scope: public Capsule gallery/publishing, machine-owner
API tokens, `device`/`thread` scopes, room-less Capsules, operator assignment/escalation/
multi-response, delta surface patches, advanced localization, and reserved primitives.
