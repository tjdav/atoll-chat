# Client rebuild — phase index

Clean-slate rebuild of `packages/app` on Coralite 1.5.0. Verbatim phase documents were split from
`docs/specs/AC client team_chat-history.md` (lines 26,341–56,949) and are being patched in place.

## Status

- **Phase 0 — living design spec:** in progress. `packages/ui` + `packages/design` scaffolded;
  §4.1–4.11 complete: 72 screens, 191 state variants × 3 viewports = 573 screenshots;
  `INVENTORY.md` generated from 75 components. Loading states were split into three separate
  components (skeleton list, spinner, progress ring). Phase 0.9 complete:
  `docs/design/handover.md` regenerated with 573 linked screenshots and the 75-component inventory.
  Next: Phase 1 task-body patches across the 17 phase documents.
- **Phase 1 — plan regeneration:** in progress. 17 phase docs split; authoring rules, server
  coordination, and the authoritative `amendments-register.md` written; every phase doc now points
  to the register. Scoped renames applied (Phase H V2-94 → V2-204, Phase P V2-51/54 → `-native`).
  Full inline rewriting of legacy task bodies remains optional follow-up work.
- **Phase 2 — app rebuild:** in progress. Phase B branch replaces the old `packages/app` with a
  Coralite 1.5.0 clean slate consuming `@atoll/ui`; 4 plugin-order unit tests and 3 Playwright
  viewport smoke tests pass. Phases C–D in progress: plugin positions 0–14 registered in canonical
  order with two-phase contexts (including V2-69 TURN, V2-51 biometrics and V2-54 pickers).
  Phase E complete: Level 2 plugins 15–23 plus semantic auth-gate routes and the app shell page.
  Phase F complete: `app.html` composes the shared conversation list, thread and composer.
  Phase G complete: Capacitor and Tauri wrapper configs added; native binaries/signing blocked by
  V2-V-16. Phase H complete: 33 of 34 plugins registered (extensions lands in Phase N), with
  two-phase MLS commit, KT hashing and safety numbers. Phase I in progress: read state,
  reactions/replies/edits, disappearing timers and X25519 envelopes implemented and tested.
  Phase J complete: C2SP attachment encryption/upload/download plus curation surfaces through
  a hash-driven outlet in `/app/`. Phase K complete: call/session/P2P/push signalling with TURN
  `urls` arrays and client-side Ed25519 signal verification. Phase L in progress: `<setting-field>`
  dispatcher and an 11-section settings outlet inside `/app/`. Phase M complete: service-worker
  read-state, Android inline-reply bridge, and notification categories. Phase N complete: all 34
  plugins registered, extension helpers for the SDK gaps, no bots in v1. Phase O complete:
  RFC 9497 OPRF with the official ristretto255-SHA512 test vector and identity-rotation events.
  Phase P complete: Capacitor/Tauri bridges for biometrics and pickers with web fallbacks.
  Phase Q in progress: coralite check lint, CSP directives, and reusable web/native workflows.
- **Phase 3 — design handover:** not started.

## Phase map

| # | File | Phase | Task count (pre-amendment) | Notes |
|---|---|---|---|---|
| A | `client01-phase-a-verification.md` | Verification | 14 | Re-validate 1.5.0 API; partially satisfied by Phase 0.1 |
| B | `client02-phase-b-setup.md` | Setup | 5 | Clean slate + tokens + test batches + native harness + V2-00g |
| C | `client03-phase-c-foundation.md` | Foundation | 13 | Component inventory feeds this phase |
| D | `client04-phase-d-infrastructure.md` | Infrastructure | 12 | V2-69 moves here; V2-51/54 added; V2-24 deleted |
| E | `client05-phase-e-auth-gate.md` | Auth Gate | — | |
| F | `client06-phase-f-chat-core.md` | Chat Core | 15+ | |
| G | `client07-phase-g-wrapper-projects.md` | Wrapper Projects | — | |
| H | `client08-phase-h-mls-encryption.md` | MLS Encryption | 6 | V2-94 → V2-204 (applied) |
| I | `client09-phase-i-messaging-features.md` | Messaging Features | 19 | |
| J | `client10-phase-j-attachments.md` | Attachments | — | Curation V2-205–208 folded in; v3.0.6 contract |
| K | `client11-phase-k-comms.md` | Comms | — | V2-69 removed to Phase D; V2-51/54 → `-native` |
| L | `client12-phase-l-settings.md` | Settings | 4 | V2-94b setting-field dispatcher |
| M | `client13-phase-m-notifications.md` | Notifications | 4 | |
| N | `client14-phase-n-extensions.md` | Extensions | 3 + 1 conditional | V2-24 deleted; no bots in v1 |
| O | `client15-phase-o-security.md` | Security | 3 | |
| P | `client16-phase-p-platform-native-integration.md` | Platform Native | — | V2-51/54 → `-native` |
| Q | `client17-phase-q-build-pipelines.md` | Build Pipelines | 6 | `coralite check`; workflow_call; CSP edits |

## Critical path (pre-amendment, to be recomputed)

Verification → Setup (incl. V2-00g) → Foundation → Infrastructure (incl. V2-69, V2-51, V2-54) →
Auth Gate → Chat Core → MLS → Messaging → Attachments + curation → Comms → Settings (incl. V2-94b)
→ Notifications → Platform native → Build Pipelines.

V2-69 moved from Phase K to Phase D, unblocking Phase J P2P work. V2-00g enforces the canonical
34-plugin order. Phase H V2-94 is now V2-204; Phase L V2-94 (settings shell) is unchanged.
All task-level amendments are in `amendments-register.md`.

## Cross-cutting documents

- `amendments-register.md` — authoritative task-level patch list for all 17 phases
- `authoring-rules.md` — confirmed against Coralite 1.5.0
- `server-coordination.md` — closed attachment contract and remaining server asks
- `packages/design/INVENTORY.md` — generated component/state matrix
- `docs/design/handover.md` — regenerated handover with 573 linked screenshots

## Residual blockers (final)

- **V2-V-15** cross-platform webview parity: cannot be measured without iOS/Android/WebView2/
  WebKitGTK devices and runners. A capability matrix remains to be populated.
- **V2-V-16** native test infrastructure: wrapper configs and CI workflows exist; toolchains,
  signing and self-hosted macOS runners are not provisioned.
- **Server v3.0.6**: deployed `docs/openapi.json` still reports `3.0.4`; attachment integration
  tests remain blocked until the server team deploys the bucket/tolerance contract.
- **Resolved in the final pass:** V2-V-01, V2-V-02, V2-V-03, V2-V-09 and the `@atoll/extend`
  peer/helper gaps. Verification fixtures live in `packages/design/src/pages/verify-*.html`.

## End-to-end harness

Dual-mode Playwright suite at `packages/app/tests/e2e/`: fixture mode (`test:e2e`) runs five flows —
registration, login, message send/sync/read-state, attachment upload/download, and call signalling —
using real OPAQUE in the browser. Local-server mode (`start-e2e-server.sh` + `test:e2e:local`) targets
the local Rust server with a fresh DB, ALTCHA disabled and v3.0.6 attachment settings.

## Design reference curation

Google Stitch exports live in `docs/design/stitch/`. The first batch covers §4.1 auth screens and is
indexed with status/hallucination notes in `docs/design/stitch/index.md`. Instance selection from the
Stitch export was promoted to a real v1 requirement, §4.1.7 + Settings row, tracked as V2-209.
