# Full-Stack Live End-to-End Tests (Rust + SQLite)

Run the unified full-stack E2E suite against the real Rust Axum server and a fresh temporary SQLite database:

```sh
pnpm --filter @atoll/app test:e2e
```

Playwright's `global-setup.js` automatically:
1. Builds `packages/app/dist` (`coralite build`).
2. Builds the Rust server binary (`cargo build --bin server`).
3. Starts the local server via `packages/app/scripts/start-e2e-server.sh` with a clean SQLite database at `/tmp/opencode/atoll-e2e.db`, local FS attachment storage, calling + TURN enabled, and the `core.hangouts` `voice` session type configured.
4. Waits for `/health`, runs all specs in `tests/e2e/`, and stops the server in `global-teardown.js`.

## Specs
- `flows.spec.js`: Real OPAQUE registration/login (with `/api/v1/oprf/blind`), room messages + `/api/v1/users/me/sync` + read-state, C2SP encrypted attachment upload + 206 Range download, TURN + call join/signal/end, and two-context device linking.
- `extensions-live.spec.js`: Live browser UI flows across `core.admin`, `core.chat`, `core.links`, `core.settings`, `core.profile`, `V2-209` capabilities probe, `core.hangouts`, `core.calls`, and `core.join` with strict `/api/v1/*` error guards and SQLite persistence checks.

## Environment Overrides
- `ATOLL_E2E_BASE_URL` — Target an already-running server instead of spawning a local one (default: `http://127.0.0.1:8080`).
- `ATOLL_E2E_USERNAME` / `ATOLL_E2E_PASSWORD` — Override the seeded owner credentials.
