# Atoll Bot Platform (Capsules / Bobtail)

The bot platform lets Atoll users deploy private **Capsules**: versioned units that contain a
validated Bot AST, optional generated Coralite UI, declared commands/settings/surfaces/asset
slots, and a runtime-managed bot identity. The server never decrypts private Capsule or bot
content; the runtime executes AST events and clients render Capsule UI in a sandboxed host.

## Architecture at a glance

| Layer | Location | Responsibility |
| --- | --- | --- |
| Specifications | [`../specs/bot-spec-v1.md`](../specs/bot-spec-v1.md), [`../specs/bobtail-spec-v1.md`](../specs/bobtail-spec-v1.md), [`../specs/bot-gap-register.md`](../specs/bot-gap-register.md) | Normative contracts, schemas, lifecycle and reserved seams |
| Server | `server/src/bot/`, `server/src/routes/bot_*.rs`, `server/src/bot_config.rs` | Identity, KT leaves, grants, encrypted state/settings/surfaces/assets, commands, events, operator queue, webhooks, quotas, cascades |
| Shared crypto/schema | `server/crates/bot-proto/` | Wire formats, signing, schemas and test profile |
| Runtime | `server/crates/bot-runtime/` | Runtime control jobs, bot keystore, durable event execution, state migrations, host API bridge |
| Builder engine | `server/crates/bobtail-engine/` | Recipe matching/composition, dry-run simulation, validator and compile/encrypt responses |
| Client | `packages/app/src/plugins/{bot,chat,capsule}-plugin.js`, `packages/app/src/lib/bot/`, `packages/app/src/extensions/{bots,operator-console}/` | Bot crypto/API helpers, builder/grants/settings/inbox UI, Capsule surface host, publisher keys, operator console |
| Shared UI | `packages/ui/components/` | Generic components (for example `notification-host`, `ui-profile`) without bot domain knowledge |

See [`authoring.md`](authoring.md) for the Capsule/recipe contract and
[`operations.md`](operations.md) for deployment, migration, backup, retention and security
runbooks. [`conformance.md`](conformance.md) traces implemented areas to code and tests.

## Core workflows

1. **Build and preview** — the owner matches/composes a recipe through server-mediated builder
   endpoints. Intent, match and preview calls never include tenant identifiers; previews are
   ephemeral and drafts live client/server draft storage only.
2. **Deploy** — owner confirmation creates a Capsule instance and pending bot identity. Runtime
   provisioning generates the bot identity, command and MLS keys, submits them to the server and
   records the KT leaf.
3. **Grant to a room** — a room owner/admin approves an explicit capability subset. Content
   capabilities (`read_content`, including dependency closure) add the bot as a full CoreCrypto
   MLS member via `bot-{bot_id}` pending adds/welcomes/removes; expanded capabilities on upgrade
   require room re-approval (`upgrade_pending`).
4. **Invoke** — room members use namespaced slash commands, command palette entries, generated
   Capsule UI actions or direct API calls. Commands are encrypted to the bot command key, stored
   durably, executed by the runtime and returned as encrypted durable results.
5. **Output** — the runtime may post signed bot room messages/attachments/reactions/edits, publish
   encrypted shared + per-user overlay surface states, write scoped state/settings, send encrypted
   DMs/local messages, enqueue operator requests, or make allowlisted network/webhook/LLM calls.
6. **Upgrade** — the owner creates immutable Capsule versions. Activation asks the runtime to
   load the new version and run state migrations; failed migrations leave the runtime pinned to
   the previous working version. Rooms with newly required capabilities must reapprove.
7. **Revoke/delete** — revoking a grant queues MLS removal and eventually removes room-scoped bot
   data; deleting rooms/sessions/users cascades scoped state, surfaces, assets and timers.

## Configuration summary

Bot platform features are off by default. Read [`operations.md`](operations.md) for the complete
environment matrix and defaults. The main switches are `BOTS_ENABLED`, `CAPSULES_ENABLED`,
`BOT_ENGINE_AVAILABLE`, `BOT_ENGINE_URL`, `BOT_RUNTIME_ENROLLMENT_TOKEN`, the MLS content
switches `BOT_MLS_CONTENT_ENABLED` / `BOT_RUNTIME_MLS_ENABLED` plus required `BOT_MLS_DOMAIN`,
and the optional `BOT_OPERATOR_QUEUE_ENABLED`, `BOT_WEBHOOKS_ENABLED`, and `BOT_LLM_PROXY_ENABLED`
flags.

The authoritative HTTP contract is generated at [`../openapi.json`](../openapi.json) from the
server route annotations. Keep it in sync with `server openapi generate --out docs/openapi.json`.

## Testing

- Server suites live in `server/tests/bot_*.rs` (see [`operations.md`](operations.md#verification)).
- Client suites live in `packages/app/tests/bot-*.test.js` plus component/plugin tests.
- Shared runtime/engine/proto tests run with the server crate workspace.
- Run the client unit suite with `pnpm --filter @atoll/app test:unit`, and server tests through
  the batch targets or individual `cargo test --test bot_...` commands.
- Run the live browser build/deploy/grant/surface-action and CoreCrypto MLS `keyword-alert`
  decrypt/match/reply/revoke flows against the real server, engine and runtime with
  `ATOLL_E2E_BOTS=1 pnpm --filter @atoll/app exec playwright test --config
  playwright.e2e.config.js tests/e2e/bot-platform-live.spec.js`.
