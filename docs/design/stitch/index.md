# Stitch reference index

Status values:
- `implemented-with-deviations` — screen exists in the app; ignore listed deviations.
- `missing-requirement` — real feature absent from the current spec; promoted to a plan task.
- `unusable` — raw export could not be used; see note.

| Screen | File | Platform | Status | Notes |
|---|---|---|---|---|
| §4.1.1 Login | [`mobile/4.1.1-login.png`](mobile/4.1.1-login.png) | mobile | implemented-with-deviations | Crab mascot replaces locked brand; "Welcome to Atoll Chat" / "Sign in to continue" copy differs from locked "Sign in" / "Welcome back"; "Create an account" rendered as a button; "Change chat location" link promoted to §4.1.7. |
| §4.1.2 Register — choose own | [`mobile/4.1.2-register-choose-own.png`](mobile/4.1.2-register-choose-own.png) | mobile | implemented-with-deviations | "Join the island" copy is hallucinated; ALTCHA widget missing; segmented control sits below invite code rather than above both modes; "Defaults to your username if left blank" hint is extra. |
| §4.1.2 Register — generate one | [`mobile/4.1.2-register-generate-one.png`](mobile/4.1.2-register-generate-one.png) | mobile | implemented-with-deviations | Curated copy was re-rendered from `code.html` to make `Generate one` unambiguously the active segment. The Stitch layout already places the control after invite code and above the username fields; the living-spec component was corrected to use the same grouping (it previously put the control above invite code). Theme cards, candidate rows and Reroll match the spec; ignore crab mascot, "Join the island" and the missing ALTCHA widget. |
| §4.1.3 Username save | [`mobile/4.1.3-username-save.png`](mobile/4.1.3-username-save.png) | mobile | implemented-with-deviations | Warning banner, Copy/Download gate and confirmation match the spec; "This is the last step before you enter the app" is extra copy. |
| §4.1.4 Recovery codes | [`mobile/4.1.4-recovery-codes.png`](mobile/4.1.4-recovery-codes.png) | mobile | implemented-with-deviations | Severe hallucination: only one code tile (#8) instead of the 2×4 grid; serif typography and "ZERO-KNOWLEDGE RECOVERY" label are off-system. Keep the 8-code grid, warning copy and confirmation pattern from the living spec. |
| §4.1.5 Recovery | [`mobile/4.1.5-recovery.png`](mobile/4.1.5-recovery.png) | mobile | implemented-with-deviations | Raw `screen.png` was blank; re-rendered from `raw/recover_your_account/code.html`. Fields and warning match the spec; ignore crab mascot and "Passwords do not match" error state being pre-populated. |
| §4.1.7 Server / instance selection | [`mobile/4.1.7-instance-selection.png`](mobile/4.1.7-instance-selection.png) | mobile | missing-requirement | Real feature, not a hallucination: choose the Atoll island instance at entry and again from Settings. Tracked as V2-209. "SERVER SETUP" header, scan-QR and enterprise hub names are illustrative only. |
| §4.9 Settings — Server / instance row | — | — | missing-requirement | No Stitch export yet; add a row under Account/Chats that opens §4.1.7. Tracked as V2-209. |
| §4.7.2 Incoming call (voice) | [`mobile/4.7.2-incoming-call-mobile.png`](mobile/4.7.2-incoming-call-mobile.png) | mobile | implemented-with-deviations | Layout matches: caller avatar, name, room pill, call type, Decline/Accept and Message. Purple avatar colour is an example only; `ATOLL SECURE` and glow effects are ignored. |
| §4.7.3 In-call — voice 1:1 | [`mobile/4.7.3-in-call-voice-1to1-mobile.png`](mobile/4.7.3-in-call-voice-1to1-mobile.png) | mobile | implemented-with-deviations | Caller avatar and six-bar waveform were adopted into the living spec (with locked tokens and reduced-motion handling). `ATOLL SECURE`, shield badge, `HD Voice` and the purple example colour are ignored. |
| Stitch design document | `raw/atoll_chat/DESIGN.md` | — | unusable | Generated design notes with hallucinations; kept as raw input only, not a source of truth. |

Auth-gate screenshots in `packages/design/screenshots/` remain the canonical rendered output for all §4.1 screens.
