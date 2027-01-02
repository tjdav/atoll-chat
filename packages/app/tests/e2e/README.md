# Full-Stack Live End-to-End Tests (Rust + SQLite)

Run the unified full-stack E2E suite against the real Rust Axum server and a fresh temporary SQLite database:

```sh
pnpm --filter @atoll/app test:e2e
```

Playwright's `global-setup.js` automatically:
1. Generates the local SQLite/CoreCrypto WASM assets (`scripts/build-sqlite-worker.mjs`) and builds `packages/app/dist` (`coralite build`).
2. Builds the Rust server binary (`cargo build --bin server`), plus the engine/runtime binaries when `ATOLL_E2E_BOTS=1`.
3. Starts the local server via `packages/app/scripts/start-e2e-server.sh` with a clean SQLite database at `${TMPDIR:-/tmp}/atoll-e2e/atoll.db` (override with `ATOLL_E2E_DIR`), local FS attachment storage, calling + TURN enabled, and the `core.hangouts` `voice` session type configured.
4. Waits for `/health`, runs all specs in `tests/e2e/`, and stops the server (and optional bot services) in `global-teardown.js`.

## Specs
- `flows.spec.js`: Real OPAQUE registration/login (with `/api/v1/oprf/blind`), room messages + `/api/v1/users/me/sync` + read-state, C2SP encrypted attachment upload + 206 Range download, TURN + call join/signal/end, and two-context device linking.
- `extensions-live.spec.js`: Live browser UI flows across `core.admin`, `core.chat`, `core.links`, `core.settings`, `core.profile`, `V2-209` capabilities probe, `core.hangouts`, `core.calls`, and `core.join` with strict `/api/v1/*` error guards and SQLite persistence checks.
- `account-security-live.spec.js`: Recovery-code regeneration and deleting a throwaway account from the settings.
- `realtime-typing.spec.js`: Typing indicators over a local Sockudo relay (opt-in, see below).
- `bot-platform-live.spec.js`: Opt-in (`ATOLL_E2E_BOTS=1`) live bot flows: build/preview/deploy a Magic 8-Ball Capsule through the UI, wait for runtime provisioning, compile/create/activate version 1.0.0, grant it to a room, open the generated surface and verify the decrypted durable action result; and build/approve a `keyword-alert` Capsule, grant `read_content` + `post_message`, wait for CoreCrypto MLS join, verify a decrypted plain-text `replyTo` reply to a matching human message, verify ciphertext/sync do not expose plaintext, check case-sensitive non-matches, and revoke the room grant.

## Bot Platform (optional)
Set `ATOLL_E2E_BOTS=1` to have the harness also build and start `bobtail-engine` and
`atoll-bot-runtime`, configure `BOTS_ENABLED` / `CAPSULES_ENABLED`, enable bot MLS content
(`BOT_MLS_CONTENT_ENABLED=true`, `BOT_MLS_DOMAIN=127.0.0.1`, runtime `BOT_RUNTIME_MLS_ENABLED=true`)
and the engine/runtime tokens, then run the live bot spec. Without the flag the bot spec is
skipped and the server starts with bots and bot MLS content disabled.

```sh
ATOLL_E2E_BOTS=1 pnpm --filter @atoll/app exec playwright test --config playwright.e2e.config.js tests/e2e/bot-platform-live.spec.js
```

## Realtime Relay (optional)
Realtime specs (typing indicators) need a Sockudo relay. Start one locally
(Docker required), then run the suite with the opt-in flag - the server is
pointed at the relay on `:6001` with the matching app credentials:

```sh
bash packages/app/scripts/start-e2e-sockudo.sh
ATOLL_E2E_REALTIME=1 pnpm --filter @atoll/app test:e2e
```

Without the flag those specs are skipped and the rest of the suite runs as
before (the relay stays off the mainline because its extra realtime traffic
makes unrelated specs flaky on a loaded machine).

For local development, `ATOLL_DEV_REALTIME=1 pnpm dev` (or running
`packages/app/scripts/start-dev-server.sh` directly) starts or reuses the same
Sockudo relay with the fixture credentials and wires `WEBSOCKET_URL` /
`PUSHER_APP_*`, so the dev server does not log unreachable publish attempts.
The flag is opt-in; default dev startup stays offline-usable.

## Environment Overrides
- `ATOLL_E2E_DIR` — Base directory for the E2E database, attachments, models, key transparency log, session types, relay config, server PID files, and optional bot runtime keystore/logs (default: `${TMPDIR:-/tmp}/atoll-e2e`).
- `ATOLL_E2E_BASE_URL` — Target an already-running server instead of spawning a local one (default: `http://127.0.0.1:8080`). An explicit external server is reused as-is; `ATOLL_E2E_BOTS=1` only starts local bot services.
- `ATOLL_E2E_BOTS` — Set to `1` to build/start the bot engine and runtime and enable the live bot platform spec.
- `BOT_ENGINE_URL`, `BOT_ENGINE_SERVICE_TOKEN`, `BOT_RUNTIME_ENROLLMENT_TOKEN` — Override the default local bot service endpoint/tokens.
- `BOT_MLS_CONTENT_ENABLED`, `BOT_MLS_DOMAIN`, `BOT_RUNTIME_MLS_ENABLED` — Override the live bot MLS content defaults (`true`, `127.0.0.1`, `true`); the browser CoreCrypto domain follows `location.hostname`.
- `ATOLL_E2E_USERNAME` / `ATOLL_E2E_PASSWORD` — Override the seeded owner credentials.

## Troubleshooting
Sporadic failures are almost always stale state, not regressions. Reset before a full run:

```sh
pkill -f '[s]erver/target/debug/server'
rm -f "${ATOLL_E2E_DIR:-${TMPDIR:-/tmp}/atoll-e2e}/atoll.db"*
```

Common causes:
- **A server left running from an earlier session.** `global-setup.js` now stops a leftover server and starts a fresh one on a clean database; only an explicitly configured `ATOLL_E2E_BASE_URL` is reused as-is.
- **Stale `dist`.** The harness rebuilds it, but a manual `coralite build` without `CORALITE_PRESERVE_TESTID=true` strips the test ids the specs rely on.
- **Rate limits / duplicate usernames from a reused DB.** Registration and OPRF endpoints throttle per IP; a fresh DB avoids cascading login failures.
- **Port 8080 busy.** Copy `scripts/start-e2e-server.sh` with 8080→8081 and set `ATOLL_E2E_BASE_URL=http://127.0.0.1:8081`.
- **Disk full.** Check `df -h /home`; `cargo clean -p server` reclaims the build cache.

Run a single spec or test to isolate:

```sh
pnpm --filter @atoll/app exec playwright test --config playwright.e2e.config.js tests/e2e/flows.spec.js -g "message send"
```
