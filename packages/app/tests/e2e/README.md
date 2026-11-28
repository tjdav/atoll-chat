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

1. Build the app: `CORALITE_MODE=testing CORALITE_PRESERVE_TESTID=true pnpm --filter @atoll/app exec coralite build`
2. In one terminal: `bash packages/app/scripts/start-e2e-server.sh`
   - fresh temp DB, `ALTCHA_ENABLED=false`, v3.0.6 buckets/tolerance, SPA served from `packages/app/dist`
   - first registered user becomes owner; create further invite codes via `POST /api/v1/admin/invites`
3. In another terminal: `pnpm --filter @atoll/app test:e2e:local`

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
