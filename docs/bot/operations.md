# Operating the Bot Platform

This runbook covers configuration, runtime operations, backups, retention, cascade behavior and
verification. Normative behavior is in [`../specs/bot-spec-v1.md`](../specs/bot-spec-v1.md) and
[`../specs/server-spec-v3.md`](../specs/server-spec-v3.md).

## Configuration

All bot features default to off. Configuration is parsed in `server/src/bot_config.rs`; invalid
numeric values fall back to the documented defaults.

| Variable | Default | Purpose |
| --- | --- | --- |
| `BOTS_ENABLED` | `false` | Enables bot identities, grants, commands and runtime APIs |
| `CAPSULES_ENABLED` | `false` | Enables Capsule builder/version/asset routes and client surface catalog |
| `BOT_ENGINE_AVAILABLE` / `BOT_ENGINE_URL` | `false` / unset | Enables the server-mediated builder adapter to the engine |
| `BOT_ENGINE_SERVICE_TOKEN` | unset | Shared service secret for server→engine calls |
| `BOT_ENGINE_PROFILE` | `production` | `production` or `test`; `test` is rejected when `APP_ENV=production` |
| `BOT_LLM_PROVIDER`, `BOT_REVIEWER_PROVIDER` | unset | Required provider selection for production engine use unless recipe-only mode is enabled |
| `BOT_ENGINE_RECIPE_ONLY` / `BOBTAIL_RECIPE_ONLY` | `false` | Server/engine recipe-only production mode: deterministic recipe matching and declarative UI templates without external AI; unmatched intents refuse instead of calling an LLM |
| `BOT_MLS_CONTENT_ENABLED` / `BOT_RUNTIME_MLS_ENABLED` | `false` | Server/runtime gate for bot Wire CoreCrypto MLS content membership and content/history decryption; both sides must be enabled |
| `BOT_MLS_DOMAIN` | unset | Hostname (no scheme/port) used as the CoreCrypto `ClientId` domain; required when `BOT_MLS_CONTENT_ENABLED=true` |
| `BOT_RUNTIME_ENROLLMENT_TOKEN` | unset | One-time enrollment credential for the runtime control plane |
| `BOT_SERVER_SIGNING_KEY_PATH` | `./data/bot-server-signing.key` | Server event-signing key file |
| `BOT_OPERATOR_QUEUE_ENABLED`, `BOT_WEBHOOKS_ENABLED`, `BOT_LLM_PROXY_ENABLED` | `false` | Optional feature gates |
| `BOT_MAX_STATE_BYTES_PER_BOT`, `BOT_MAX_STATE_KEYS_PER_BOT`, `BOT_MAX_TIMERS_PER_BOT` | 10 MiB / 10,000 / 100 | Per-bot state and timer limits |
| `BOT_MAX_MANIFEST_BYTES`, `BOT_MAX_UI_SOURCE_BYTES`, `BOT_MAX_ASSET_BYTES` | 256 KiB / 256 KiB / 50 MiB | Payload caps |
| `BOT_MAX_COMMAND_PAYLOAD_BYTES` | 64 KiB | Command ciphertext cap |
| `BOT_MAX_EVENTS_PER_MINUTE`, `BOT_MAX_WEBHOOKS_PER_MINUTE` | 600 / 120 | Rate limits; the event budget also caps bot-authored room messages per minute as a safety net for content watchers |
| `BOT_AUTO_SUSPEND_FAILURE_THRESHOLD` | `5` | Consecutive runtime failures before auto-suspend |
| `BOT_EVENT_LOG_RETENTION_DAYS` | `30` | Event/activity retention window |
| `BOT_COMMAND_TTL_HOURS` | `24` | Command expiry |
| `BOT_STATE_REVOKE_GRACE_DAYS` | `30` | Grace before revoked room-scoped state cleanup |
| `SERVER_MAX_CAPSULES_PER_USER`, `SERVER_MAX_BOTS_PER_ROOM`, `SERVER_MAX_BOTS_PER_USER` | 100 / 25 / 100 | Resource quotas |
| `BOT_LLM_DAILY_BUDGET_UNITS` | `100000` | LLM proxy budget |
| `BOT_PROXY_ALLOW_PRIVATE_IPS` | `false` | Never enable in production; SSRF guard otherwise blocks private ranges |

Keep engine service tokens, runtime enrollment tokens, and the signing key out of source control
and logs. Advertised limits are read by the client/runtime from `/api/v1/capabilities`. State and
timer quotas are enforced atomically across direct writes, transactions, migrations and concurrent
requests.

## Runtime and engine operations

- The runtime enrolls via `POST /api/v1/runtime/enroll`, stores its credential and bot keys in its
  encrypted keystore, and processes control jobs (`runtime.provision_bot`,
  `runtime.activate_capsule_version`, key rotation, revocation) plus durable bot events.
- Production refuses the deterministic `test` engine profile. The test profile is only for CI
  and automated tests.
- Bot keys are provisioned by the runtime; the server only records public keys and KT leaves.
  Key rotation requires a proof signed by the new identity key and creates a new key bundle
  version.
- Consecutive failures beyond the configured threshold transition a bot to `suspended` and emit
  an owner activity/sync event. Owners can resume from the client (`POST /bots/{id}/resume`) when
  the runtime is healthy.

## Bot MLS content membership

Bot content access uses the normal Wire CoreCrypto MLS group in each room. The server tracks one
explicit `(room_id, bot_id)` membership state in `bot_mls_memberships`:
`none`, `key-package-ready`, `pending-add`, `welcome-ready`, `joined`, `pending-remove`,
`removed`. The state, failure count and last self-repair error are surfaced on
`GET /api/v1/rooms/{room_id}/bots/{bot_id}` and bot health.

- Bots upload/download their own KeyPackages and Welcomes through the bot-authenticated
  `/api/v1/bots/me/keypackages*` and `/api/v1/bots/me/welcomes*` endpoints. The bot client id is
  always the stable `bot-{bot_id}`; the MLS domain comes from `BOT_MLS_DOMAIN` in provisioning
  and activation jobs. `POST /api/v1/bots/me/rooms/{room_id}/mls/self-repair` queues a
  repair-flagged pending add (and records failure metadata).
- Humans see bot targets in `GET /api/v1/rooms/{id}/pending-adds` (`target_bot_id`) and submit the
  Welcome at `POST /api/v1/rooms/{id}/bots/{bot_id}/welcome`. Revocation queues a bot-targeted
  pending remove in `GET /api/v1/rooms/{id}/pending-removes`.
- `bot_mls_triggers` is the durable desired-membership outbox. Reconciliation derives the desired
  state from active grants that effectively include `read_content` (including dependency closure),
  cancels stale triggers/pending rows and is rerun by key-package upload, key rotation, grant
  changes and bot maintenance. Inactive or revoked grants never keep content access.
- `GET /api/v1/bots/me/rooms/{room_id}/content` returns ciphertext rows in `(epoch, seq)` order,
  including commits and application messages after an opaque message-ID cursor (or after the
  successful MLS join baseline). Deleted, edited and self-authored messages are excluded. Newly
  posted application messages emit best-effort, `read_content`-gated `room.content_available`
  metadata events with no ciphertext or plaintext; event quota exhaustion never fails message
  submission. Runtime workloads persist their own per-room cursor and catch up from the stream.
- The runtime keeps one unconsumed normal KeyPackage per bot and replenishes it after claim,
  consume or Welcome join. Each bot has a per-bot SQLCipher CoreCrypto database under the runtime
  data directory derived from the keystore parent (`mls/<bot_id>.sqlite3`); its random database key
  is sealed in the encrypted runtime keystore and the database is deleted on bot deletion or key
  rotation. Key rotation keeps the stable `bot-{bot_id}` CoreCrypto ClientId, rotates the
  credential/KeyPackage and resets local group state while the server queues repair pending-adds.
- Runtime content catch-up drains `GET /api/v1/bots/me/rooms/{room_id}/content` per joined room
  using the persisted opaque message-ID cursor, processing commits in logical epoch order before
  subsequent epoch messages. `room-key` messages yield only the derived `room_history_key`
  (`HKDF-SHA256(..., "room-history-v1")`), never the raw RMK. `room_history_key`, cursors and local
  groups are cleared immediately when `read_content` is removed or the grant is revoked. Missing
  local groups or decrypt failures call the bot self-repair endpoint so failures surface on health.
- `watch-pattern` runs only after local MLS/ATV2 decryption and enforces its full configuration:
  `target` (`text`/`contentType`/`senderType`), `filters` (including `senderType`), and
  `roomScope` (`current`, wildcard, explicit room ID, or list). Patterns are case-sensitive literal
  substrings by default; `re:` enables bounded Rust regex matching. Content matching requires an
  active `read_content` grant.
- The `keyword-alert` recipe is a pure `watch-pattern` + `post-response` composition with required
  `keyword` and `reply` slots, a human-sender filter, case-sensitive substring matching with
  explicit `re:` support, and a plain-text reply attached via `replyTo` to the triggering
  `messageId`. It relies on server-side event/message rate limits as the safety net for noisy rooms.
- The server never stores decrypted message plaintext. Runtime MLS state and derived room-history
  keys live only in the runtime's encrypted per-bot storage.

## Database, migrations, and reset

- Bot tables are part of the normal server SQLite schema and migrations. The legacy prototype
  tables/routes are not compatible; do not restore a pre-platform bot database into this code.
- Run migrations with the standard server CLI (`server migrate`); see
  [`../../server/README.md`](../../server/README.md) for the server-wide commands.
- A full local reset requires stopping the server, removing/replacing the SQLite database and
  clearing derived runtime state intentionally. Removing the runtime keystore makes existing
  encrypted bot state/bundles permanently unreadable.

## Backup and restore

The standard encrypted server backup includes the SQLite database (including bot identities,
Capsules, grants, encrypted state/settings/surfaces/assets, commands, events, operator queue,
audit records and settings) and the OPRF key file needed to decrypt backups. Backups intentionally
do **not** include the runtime keystore or runtime master key; back those up separately with the
same care as user key material.

`bot_m5_backup_restore` verifies that encrypted bot identities, Capsule versions, grants, state,
settings, surfaces, commands, assets, queues and timers survive an encrypted server backup and
restore while a sibling runtime keystore file is excluded from the archive.

Restore procedure for the server is the standard CLI flow in
[`../../server/README.md`](../../server/README.md). After restoring:

1. Restore the matching runtime keystore/credential material before resuming bot traffic;
   otherwise encrypted bot state and capsule bundles cannot be decrypted.
2. Preserve the server bot signing key (`BOT_SERVER_SIGNING_KEY_PATH`). Replacing it makes old
   signed bot event contexts unverifiable; rotate keys deliberately through your deployment
   process.
3. Confirm KT state and publisher keys are consistent, then verify a command round trip.
4. A backup restore cannot recover private runtime keys that were not backed up.

## Retention, cleanup, and cascades

The scheduled bot maintenance job (`server/src/cleanup/bots.rs`) removes expired state, surface
snapshots/surfaces, commands, user messages, drafts, old events/timers/queue entries/replay rows,
sync events, ledger entries, pending acks, audit records and failures according to retention.
Webhook replay rows are pruned after two days.

Lifecycle cascades live in `server/src/bot/cascade.rs` and run transactionally with the room,
session or membership change:

- Room deletion removes room- and session-scoped state, timers, room settings, surfaces/assets
  and bindings, user-room state for that room, and room operator queue entries.
- Session deletion removes session-scoped state, timers, surfaces and assets.
- User leave/kick removes that user's user-room state and timers.
- Bot revocation removes future access, queues MLS removal, and schedules room-scoped cleanup
  after the grace period; bot-scope, user-scope and archive data follow account/bot ownership
  rules and GDPR deletion.

## Verification

Useful server test binaries include:

- Core/features/social/ops/engine: `bot_m1_core`, `bot_m1_features`, `bot_m1_social`,
  `bot_m1_ops`, `bot_m1_engine`, `bot_m1_engine_telemetry`.
- Runtime and E2E: `bot_m2_runtime`, `bot_m5_e2e` (Magic 8-Ball),
  `bot_m5_operator_e2e` (echo operator + pinned continuation),
  `bot_m5_upgrade_e2e` (migrations, failure pinning, reapproval), `bot_m5_ops_maintenance`,
  `bot_m5_lifecycle_cascades`, `bot_m5_runtime_failures`, `bot_m5_manage_sessions`,
  `bot_m5_post_attachment`, `bot_m5_history_filters`, `bot_m5_public_bot_metadata`,
  `bot_m5_backup_restore`, `bot_mls_runtime`.
- Security/limits: `bot_m5_security_limits` (membership/role checks, payload/rate/state/timer quotas,
  credential boundary confusion, command/result ownership and idempotency) and
  `bot_m5_command_concurrency` (concurrent request-id retries and result-finalization races).
- Ops/contract: `bot_config`, `bot_test_profile`, `migration_schema`, `backup`,
  `backup_restore`, `admin_backups`, `openapi_generation`.

Client verification: `pnpm --filter @atoll/app test:unit` and `pnpm --filter @atoll/app test`
(Playwright app suite). Keep [`../openapi.json`](../openapi.json) regenerated whenever routes or
schemas change.

## Troubleshooting

- **Bot stays `provisioning`** — check that a runtime is enrolled and processing
  `runtime.provision_bot` jobs; pending Capsules cannot be granted.
- **Commands return 403** — verify an active room grant still has `read_commands`, and that an
  upgrade requiring new capabilities was reapproved.
- **Runtime fails to activate a version** — check the migration chain and namespace versions;
  fix by publishing a new immutable version. The previous runtime version remains pinned until a
  valid activation succeeds.
- **Surface state or assets cannot load** — confirm the bot/surface scope (room, session, user),
  room membership/role, `manage_surfaces` capability, session participation for session-scoped
  state, and room publisher key epoch availability.
- **DM rejected** — unsolicited bot DMs require an active `send_direct_messages` grant plus
  per-user opt-in. Blocking a bot revokes opt-in (`bot_blocked`); replies to an invoker remain
  permitted under command rules.
- **Notification missing** — check bot preferences (`blocked`/`muted`), app notification setting,
  foreground/focused suppression, and whether the bot inbox is already open.
