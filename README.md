# Atoll Chat

Atoll Chat is a privacy-first, end-to-end encrypted group messaging app: a self-hosted Rust server and a cross-platform client built with Coralite web components (web/PWA, Android, iOS and desktop via Capacitor and Tauri).

<p align="center">
  <img src="packages/design/screenshots/4.1.1-login-desktop-idle.png" alt="Atoll Chat sign-in screen" width="32%">
  <img src="packages/design/screenshots/4.2.3-message-thread-desktop-populated.png" alt="Atoll Chat encrypted conversation" width="32%">
  <img src="packages/design/screenshots/4.7.3-in-call-desktop-video-1to1.png" alt="Atoll Chat one-to-one video call" width="32%">
</p>

## Features

- **End-to-end encryption** — MLS groups (`ts-mls`) and X25519 envelopes, encrypted key packages and attachments, plus key transparency.
- **Private accounts** — OPAQUE password authentication (`opaque-ke`), OPRF-protected username lookup, recovery codes, passkeys, device linking and encrypted profile fields.
- **Messaging** — rooms, replies, reactions, edits with history, disappearing messages, read state, typing indicators, mentions, unread dividers, pinned/starred items, invites, roles and moderation.
- **Attachments and media** — client-side encrypted uploads to filesystem or S3 storage, media grid/viewer, link previews and stickers.
- **Calls** — one-to-one and group voice/video calls using a peer-to-peer mesh or a LiveKit SFU backend, with TURN credentials.
- **Speech** — on-device Whisper transcription and Kokoro text-to-speech, with models downloaded from the server's model manifest.
- **Notifications** — Web Push, APNs and FCM delivery, a service worker and native shells.
- **Extensions and bots** — client-only UI/integration plugins via `@atoll/extend` and bot authoring via `@atoll/bot`.
- **Self-hosted** — one Rust server with SQLite, filesystem/S3 storage and configurable push, model hosting and realtime relay.

## Repository layout

| Path | Contents |
| --- | --- |
| `server/` | Rust (axum + sqlx/SQLite) encrypted chat server: auth, key transparency, messaging, attachments, push, calls signalling and Sockudo relay integration. |
| `packages/app/` | Coralite 1.5.0 client application, plugin registry, extensions, Capacitor Android/iOS projects and Tauri desktop shell. |
| `packages/ui/` | Shared design system: `ui-*` primitives, design tokens and `c-*` utility classes. |
| `packages/design/` | Executable design gallery and screenshot control generation. |
| `packages/extend/` | Extension SDK (`defineExtension`) used by the client. |
| `packages/bot/` | Node.js SDK and CLI for Atoll bots. |
| `packages/recipes/` | Bot recipe engine that composes verified primitives into bots. |
| `packages/capacitor-*` | Native Capacitor plugins for call audio, secure storage/biometrics and speech. |
| `docs/` | Client and server specifications, design spec and handover, release docs and plans. |
| `scripts/` | Repository maintenance scripts, including the third-party license report generator. |

## Tech stack

- **Server:** Rust 1.85+, axum, SQLite via `sqlx`, OPAQUE (`opaque-ke`), Sockudo/Pusher-protocol realtime relay.
- **Client:** Coralite 1.5.0 web components, `@atoll/ui`, `ts-mls`, `@wireapp/core-crypto`, `@serenity-kit/opaque`, WebRTC/LiveKit, `@huggingface/transformers` + ONNX Runtime Web.
- **Native shells:** Capacitor 7 (Android/iOS), Tauri 2 (Linux/macOS/Windows).
- **Tooling:** Node.js 24, pnpm 10.30.3 workspace, Playwright, Cargo.

## Getting started

### Requirements

- Node.js 24 (`.nvmrc`; a few packages require at least 22.22.2) and pnpm 10.30.3
- Rust 1.85+ and Cargo for the server
- Optional: Docker for the TURN and Sockudo development/E2E fixtures, plus platform toolchains (Android Studio, Xcode, Tauri) for native builds

### Run locally

```bash
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` starts the Rust server on `127.0.0.1:8080` with development paths under `/tmp/opencode/` and the Coralite dev server behind a proxy at <http://localhost:3000> (the next free port is used if 3000 is taken). API, WebSocket, health and readiness requests are proxied to the server. The first account registered becomes the instance owner; later registrations need an invite code.

Optional local fixtures can be enabled with environment variables: `ATOLL_DEV_TURN=1` starts a coturn container and `ATOLL_DEV_REALTIME=1` starts the Sockudo relay used by the E2E suite.

### Run the server directly

```bash
cd server
cp .env.example .env
cargo run
```

Migrations run automatically on startup; check <http://localhost:8080/health>. Every server setting is documented in [`server/.env.example`](server/.env.example), and more detail is in [`server/README.md`](server/README.md).

## Testing and checks

| Command | What it checks |
| --- | --- |
| `pnpm --filter @atoll/ui check` | Shared UI library lint (`coralite check`) |
| `pnpm --filter @atoll/app check` | Client lint (`coralite check`) |
| `pnpm --filter @atoll/app check:tests` | E2E test tag classification |
| `pnpm --filter @atoll/app test:unit` | Client unit tests |
| `pnpm --filter @atoll/app test` | Client build + Playwright application suite |
| `pnpm --filter @atoll/app test:e2e` | End-to-end suite (needs local server/E2E fixtures) |
| `pnpm --filter @atoll/extend test` | Extension SDK tests |
| `cd server && make test-<batch>` | Server test batches (see [`server/TESTING.md`](server/TESTING.md)); use `make test-all` for every batch |

Run server tests through the Make targets rather than an unfiltered `cargo test`; the full suite exceeds common command timeouts.

## Building and releasing

- **Web:** `pnpm --filter @atoll/app build` writes the static site to `packages/app/dist` (Cloudflare Pages deployment is described in [`docs/release-playbook.md`](docs/release-playbook.md)).
- **Desktop/mobile:** Tauri and Capacitor projects live under `packages/app/` (`tauri:build`, `cap:sync`, Android and iOS projects). Native CI builds run from `.github/workflows/build-native.yml`.
- **Release process:** follow [`docs/release-playbook.md`](docs/release-playbook.md) and the printable [`docs/release-checklist.md`](docs/release-checklist.md).

## Extensions

Client extensions are Coralite plugins declared with `defineExtension` from `@atoll/extend`. See [`packages/app/docs/extensions.md`](packages/app/docs/extensions.md) and the per-topic guides in `packages/app/docs/extensions/`. `pnpm --filter @atoll/app extensions:vocab` lists the extension vocabulary for the current components.

## Documentation

| Document | Purpose |
| --- | --- |
| [`docs/specs/client-spec-v3.md`](docs/specs/client-spec-v3.md) | Normative client specification |
| [`docs/specs/server-spec-v3.md`](docs/specs/server-spec-v3.md) | Normative server specification |
| [`docs/specs/atoll-design-spec.md`](docs/specs/atoll-design-spec.md) | Design system rules, tokens and component requirements |
| [`docs/specs/atoll-design-gaps.md`](docs/specs/atoll-design-gaps.md) | Tracked implementation divergences from the design spec |
| [`docs/design/handover.md`](docs/design/handover.md) | Design handover with the screen/state index and linked screenshots |
| [`docs/openapi.json`](docs/openapi.json) | Server API contract |
| [`server/README.md`](server/README.md) | Server setup, roles, registration flow and endpoints |
| [`packages/app/docs/extensions.md`](packages/app/docs/extensions.md) | Extension authoring guide |
| [`packages/bot/README.md`](packages/bot/README.md) | Bot SDK guide |
| [`packages/design/README.md`](packages/design/README.md) | Design gallery and screenshot generation |
| [`AGENTS.md`](AGENTS.md) | Binding architecture and contribution conventions |

## Contributing

Read [`AGENTS.md`](AGENTS.md) before making changes: it defines the Coralite template, serialization, attribute, plugin and component-reuse rules for this repository. Use the checks in the table above to validate changes, and keep documentation and the design gallery in sync when UI changes.

## License and third-party notices

Atoll Chat is licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`); see [`LICENSE`](LICENSE). No CLA is required and the project is not relicensed.

Third-party attributions and license texts are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md); the generated inventory of production npm dependencies and their license texts is in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). The app also ships a public licenses page at `/licenses` (`packages/app/public/licenses.html`) and a Settings → About screen.

**Solar Icons Set** by [480 Design](https://www.figma.com/community/file/1166831539721848736) is licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). Modified for Atoll Chat: only the icon variants used by the app are bundled, fixed `width`/`height` attributes are stripped at render time, and glyphs are sized and recolored with CSS. No endorsement by 480 Design is implied. The icons are distributed via `@solar-icons/static` 2.3.2, which is licensed under the MIT License (Copyright © 2024 Hakim Saoudi).
