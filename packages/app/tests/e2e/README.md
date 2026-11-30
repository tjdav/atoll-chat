# End-to-end flows

Five flows are covered in `flows.spec.js`: registration, login, message send/sync/read-state,
attachment upload/download, and call signalling.

## Fixture mode (default)

```sh
pnpm --filter @atoll/app test:e2e
```

`tests/e2e/fixtures/api.js` intercepts `**/api/v1/**` with Playwright routes. Registration and login
run the **real OPAQUE protocol** in the browser against the fixture server (also backed by
`@serenity-kit/opaque`), not a mocked response. Fixtures provide capabilities, rooms, messages,
sync, read-state, attachment upload/range download, TURN credentials and call endpoints.

## Local server mode

```sh
pnpm --filter @atoll/app test:e2e:local
```

Playwright's global setup builds the app, starts the local server with a fresh temp DB, waits for
`/health`, and global teardown stops the server when the run finishes. You should not need to start
or stop anything manually. ALTCHA is disabled, v3.0.6 attachment settings and TURN are configured,
and the SPA is served from `packages/app/dist` on the same origin. The first registered user becomes
owner; further invite codes come from `POST /api/v1/admin/invites`.

`ATOLL_E2E_BASE_URL` overrides the target. `ATOLL_E2E_USERNAME` / `ATOLL_E2E_PASSWORD` can seed the
login flow. Registration against the live server is skipped because it needs a disposable invite code.

## Notes

- Outbox is in-memory for this pass; reconnect replay is covered at API level.
- `RTCPeerConnection` is not exercised; call flow asserts TURN credentials, join/signal/leave/end.
- Attachment assertions use published bucket sizes and observed `AttachmentView` fields.

## Local-mode notes

- Start the server with a fresh DB via `start-e2e-server.sh` before each local run; the script deletes
  the temp DB and recreates it. It disables ALTCHA/model hosting/push, enables calling and TURN, and
  serves the built SPA from the same origin.
- Registration derives the 86-character username lookup token from the username through the real OPRF
  endpoint (`POST /oprf/blind`) and HKDF info `username-lookup-v1`.
- Message sends use the device `client_id` from `/users/me/devices`, the room epoch from
  `/rooms/{id}/epoch`, and standard-base64 ciphertext.
- TURN credentials are `POST /calls/turn-credentials`; sync requires `?since_seq=0`.

## Development server with API

`pnpm --filter @atoll/app dev` starts a reverse proxy, the Coralite dev server (HMR) and the local
Rust server together. It prefers port 3000 for the app, reserves 3001 for Coralite and 8080 for the
API; if 3000 is busy it picks the next free port and prints the actual URL. `/api/**`, `/ws/**`,
`/health` and `/ready` are proxied to the API; all other requests go to Coralite. The dev DB persists
at `/tmp/opencode/atoll-dev.db`. `pnpm --filter @atoll/app dev:ui` runs Coralite alone without an API.
