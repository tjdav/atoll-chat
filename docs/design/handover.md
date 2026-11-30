# Atoll Chat — design handover

> This document is the handover for the client design team and for Google Stitch prompts.
> The **authoritative, executable reference** is the living spec at `packages/design/`:
> a Coralite 1.5.0 mockup instance built from the shared `@atoll/ui` component library.
> Screenshots in Appendix A are generated from it — edit the component, regenerate the image.

## How to use this handover

1. Read Sections 1–11 for product context, tokens, platform contracts, screen inventory,
   component library, interactions, accessibility, iconography, copy, motion, and prompt guidance.
2. Open the linked screenshot in Appendix A for the exact screen and state you are prompting.
3. Use `packages/design/src/pages/<screen>.html` and `packages/ui/components/<component>.html`
   to see the real markup and state variants (`#state` in the URL).
4. Where this text and a screenshot disagree, the screenshot wins — regenerate the document if needed.

### Amendments folded into this regeneration

- Curation views (§4.6) are now v1 work via V2-205–208; their screenshots are included.
- P2P member picker copy uses the **128 MiB room-clamped ceiling**, not the old 100 MB text.
- Settings keys use the `app:` prefix; `_system:` is retired.
- Accessibility: do not add presence dots or online rings to avatars; `[hidden]` must be honoured.

---
## Section 0 — How to use this document

This document is the design team's source of truth. It contains:

1. **The design system** (§2) — colors, typography, spacing, motion, all values that repeat across the app.
2. **Platform contracts** (§3) — what's different between mobile, tablet, and desktop.
3. **The complete screen inventory** (§4) — every surface the app has, with layout, states, and copy.
4. **The component library** (§5) — every UI primitive and composed component.
5. **Interaction patterns** (§6) — how gestures, hovers, and keyboard behave per platform.
6. **Accessibility requirements** (§7) — WCAG AA minimum.
7. **Iconography** (§8) — the Solar icon set and how to use it.
8. **Prompt guidance for Google Stitch** (§10) — how to translate these specs into effective prompts.

**Marked as deferred:** throughout the document, surfaces and features that are deferred to v1.1 or v2 are marked `[DEFERRED]`. Design these only if there's spare capacity; do not block v1 delivery on them.

**What Google Stitch generates well:** static layouts, distinctive screens, empty states, component variations. **What it struggles with:** long lists with real data, complex multi-state transitions, exact pixel alignment. **Approach:** use Stitch for the screen structure and visual vocabulary; use Figma for the states matrix, spacing system, and pixel-perfect mockups.

---

## Section 1 — Product context (30-second version)

Atoll Chat is a **self-hosted, end-to-end encrypted group messaging client**. The server is untrusted — it never sees plaintext messages, keys, or usernames. The client is the trust boundary.

The app runs on **iOS, Android, macOS, Windows, Linux, and the web** from a single codebase. All six platforms launch simultaneously in v1.

**Design posture:**
- **Privacy-first.** No presence dots, no "last seen," no read receipts unless mutual opt-in. Encryption is visible, not hidden.
- **Chat-first.** Every screen serves conversation. No dashboard bloat.
- **Proven patterns.** Adopt WhatsApp/Signal/iMessage conventions for messaging. Adopt Discord conventions for channels, roles, and voice. Adopt Notion/Linear conventions for polish and density.
- **Modest chrome.** The content is the interface. Glass, subtle elevation, no loud gradients.

**The user's mental model:** "This is a normal chat app that happens to be more private than the others." The UI should feel familiar within the first 30 seconds. Encryption badges should be visible but not preachy.

---

## Section 2 — Design system

This section defines every token that repeats. Use these values exactly. Component designs should reference tokens, not raw hex values, so dark mode and theming work.

### 2.1 Color palette (locked)

The palette is fixed. Do not introduce additional hues.

| Token | Value | Usage |
|---|---|---|
| `--accent-500` (Lagoon Blue) | `#2FB6AA` | Primary buttons, active states, links, outgoing bubbles |
| `--accent-700` (Dark Aquamarine) | `#297370` | Accent text on light backgrounds, hover states |
| `--accent-warm-500` (Coral Reef) | `#EC7562` | Reactions, mentions, warm emphasis — **never** for destructive actions |
| `--neutral-warm-50` (Papaya Whip) | `#F9F1E4` | Optional warm neutral for accents, not surfaces |
| `--neutral-warm-200` (Beige Skin) | `#E0C0A9` | Optional warm neutral for accents |

**Destructive actions** (delete, wipe, remove) use a distinct red family, **not** coral: `#E55050` light mode, `#FF6B6B` dark mode.

**Semantic colors:**

| Token | Light | Dark | Usage |
|---|---|---|---|
| `--success` | `#4CAF50` | `#66BB6A` | Confirmation, verified badges |
| `--warning` | `#FFA726` | `#FFB74D` | Warnings, degraded states |
| `--danger` | `#E55050` | `#FF6B6B` | Destructive actions, errors |
| `--info` | `#2196F3` | `#64B5F6` | Informational |

**Dark mode accent adjustment:** `--accent-500` brightens to `#4DD0C4` in dark mode. `--accent-700` stays the same. `--accent-warm-500` stays the same.

### 2.2 Surface elevation (four levels)

| Token | Light | Dark | Usage |
|---|---|---|---|
| `--surface-0` | `#FFFFFF` | `#1A1A1A` | App background, thread background |
| `--surface-1` | `#F5F5F5` | `#252525` | Incoming bubble, rail, list rows |
| `--surface-2` | `#EAEAEA` | `#333333` | Composer, cards, overlay frames |
| `--surface-3` | `#D9D9D9` | `#444444` | Popovers, tooltips, hover states |

**Rule:** every surface increases opacity or darkens by exactly one step. No arbitrary grays.

### 2.3 Text and border

| Token | Light | Dark |
|---|---|---|
| `--text-primary` | `#111111` | `#F5F5F5` |
| `--text-muted` | `#666666` | `#999999` |
| `--text-inverse` | `#FFFFFF` | `#111111` |
| `--border-1` | `#E0E0E0` | `#333333` |
| `--divider` | `#EEEEEE` | `#2A2A2A` |

### 2.4 Spacing scale (4px base)

| Token | Value |
|---|---|
| `--space-1` | 4px |
| `--space-2` | 8px |
| `--space-3` | 12px |
| `--space-4` | 16px |
| `--space-6` | 24px |
| `--space-8` | 32px |
| `--space-12` | 48px |
| `--space-16` | 64px |

**Rules:**
- Component internal padding: `--space-2` (buttons), `--space-4` (cards).
- Layout gaps: `--space-2` (tight rows), `--space-4` (default), `--space-6` (sections).
- Screen edges: `--space-4` on mobile, `--space-6` on tablet, `--space-8` on desktop.

### 2.5 Typography

System font stack (renders natively on each platform):

```
--font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif
--font-mono: ui-monospace, "SF Mono", Consolas, monospace
```

| Token | Value | Usage |
|---|---|---|
| `--font-size-xs` | 12px | Timestamps, metadata, hints |
| `--font-size-sm` | 14px | Secondary text, list previews |
| `--font-size-base` | 16px | Body, messages |
| `--font-size-lg` | 18px | Section headers |
| `--font-size-xl` | 20px | Page titles |
| `--font-size-2xl` | 24px | Modal titles, auth screens |

**Weights:** `400` (normal), `500` (medium — labels), `600` (semibold — headings), `700` (bold — emphasis).

**Line height:** `1.5` for body, `1.25` for headings.

### 2.6 Radii

| Token | Value | Usage |
|---|---|---|
| `--radius-sm` | 4px | Chips, tags |
| `--radius-md` | 8px | Buttons, inputs, cards |
| `--radius-lg` | 12px | Composer, sheets |
| `--radius-xl` | 18px | Message bubbles |
| `--radius-full` | 9999px | Avatars, pills |

**Message bubbles** use `18px` on all corners. Grouped messages tighten inner corners to `4px` (see §4.4.3).

### 2.7 Shadows

| Token | Light | Dark |
|---|---|---|
| `--shadow-1` | `0 1px 2px rgba(0,0,0,0.05)` | `0 1px 2px rgba(0,0,0,0.3)` |
| `--shadow-2` | `0 2px 8px rgba(0,0,0,0.08)` | `0 2px 8px rgba(0,0,0,0.4)` |
| `--shadow-3` | `0 4px 16px rgba(0,0,0,0.12)` | `0 4px 16px rgba(0,0,0,0.5)` |

### 2.8 Motion

| Token | Value | Usage |
|---|---|---|
| `--motion-duration-fast` | 120ms | Micro-interactions, toggles |
| `--motion-duration-normal` | 200ms | Standard transitions |
| `--motion-duration-slow` | 320ms | Modal entrances |
| `--motion-ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | Elements entering |
| `--motion-ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | Elements transitioning |

**Reduced motion:** all animations respect `prefers-reduced-motion: reduce`. When reduced, motion is skipped; state changes are instant.

### 2.9 Z-index tiers

| Tier | Value | Surface |
|---|---|---|
| `--z-tooltip` | 100 | Tooltips |
| `--z-dropdown` | 200 | Dropdowns, selects |
| `--z-popover` | 300 | Popovers, autocomplete, pickers |
| `--z-contextmenu` | 400 | Right-click menus |
| `--z-drawer` | 500 | Room settings drawer (desktop) |
| `--z-sheet` | 600 | Bottom sheets (mobile) |
| `--z-modal` | 700 | Centered modals |
| `--z-toast` | 800 | Toasts, banners, call PiP |

**Rule:** a modal always outranks a popover. A dropdown inside a modal sits at `--z-modal` + local offset. Follow the floating controller's automatic tier assignment.

### 2.10 Safe areas

Full-screen surfaces respect device safe areas:

```
env(safe-area-inset-top)
env(safe-area-inset-bottom)
env(safe-area-inset-left)
env(safe-area-inset-right)
```

- Headers include `safe-area-inset-top`.
- Bottom nav and composer include `safe-area-inset-bottom`.
- Landscape side insets respected on notched devices.
- Viewport height uses `100dvh` (dynamic viewport), not `100vh`.

### 2.11 Layout metrics

| Token | Value | Notes |
|---|---|---|
| `--rail-width` | 64px | Desktop rail |
| `--list-panel-width-min` | 320px | Desktop list |
| `--list-panel-width-max` | 400px | Desktop list |
| `--header-height` | 56px | App header |
| `--bottom-nav-height` | 56px | Mobile nav |

---

## Section 3 — Platform contracts

The app runs on six platforms. Three layout modes matter at design time.

### 3.1 Desktop (≥1024px viewport)

Three-panel layout:

```
┌──────┬──────────────┬──────────────────────────────┐
│ Rail │ List Panel   │ Detail Panel                 │
│ 64px │ 320-400px    │ flex                         │
└──────┴──────────────┴──────────────────────────────┘
```

- **Rail** (64px): vertical icon strip. Current rail highlighted. Each icon has a label below it.
- **List Panel** (320–400px): the current extension's list (conversation list, member list, bot list). Rows are 72px tall.
- **Detail Panel** (flex): the selected item's detail. Message thread, settings, media viewer.

**Chrome patterns:**
- Modals: centered sheets with a backdrop. Max width 480–600px.
- Room settings: off-canvas right drawer within Panel 3, width `min(480px, 40%)`. No backdrop scrim.
- Popovers: anchored to the trigger with an arrow.
- Hover states: active on all interactive elements.
- Focus rings: visible on keyboard navigation only.
- Context menus: right-click.

### 3.2 Tablet (768–1023px)

Two-panel layout:

```
┌──────────────┬──────────────────────────────┐
│ List Panel   │ Detail Panel                 │
│ 320-400px    │ flex                         │
└──────────────┴──────────────────────────────┘
┌─────────────────────────────────────────────┐
│ Bottom Nav (5 items)                         │
└─────────────────────────────────────────────┘
```

- Rail becomes bottom nav (max 5 items).
- List + detail side by side, same as desktop.
- Modals are bottom sheets or centered.

### 3.3 Mobile (<768px viewport)

Single-column stack:

```
┌──────────────────────────────┐
│ Header (with back/close)     │
├──────────────────────────────┤
│ Content                       │
│                               │
│                               │
├──────────────────────────────┤
│ Bottom Nav or Composer        │
└──────────────────────────────┘
```

- One view at a time. Navigating from list to detail pushes a full-screen view.
- Back button (←) returns to the list. Close (✕) dismisses modals.
- Bottom nav (max 5 items): Chat, Media, Settings + up to 2 more from extensions.
- Composer is at the bottom; virtual keyboard pushes it up.
- Safe areas respected on all edges.

### 3.4 Cross-platform layout summary

| Surface | Mobile | Tablet | Desktop |
|---|---|---|---|
| Rail | Bottom nav | Bottom nav | Left rail |
| List + Detail | Single column | Two panels | Three panels |
| Modals | Full-screen or sheet | Sheet or centered | Centered with backdrop |
| Room Settings | Full-screen modal | Sheet | Off-canvas drawer |
| Slash palette | Bottom sheet above keyboard | Drop-up above composer | Drop-up above composer |
| Context menu | Long-press | Long-press | Right-click |
| Hover | N/A | Hover available | Hover expected |
| Keyboard | Virtual | Virtual + optional physical | Physical |

### 3.5 Design files required

For each screen, provide designs at three breakpoints:

- **Mobile:** iPhone 15 (390×844) at 1× (no 2×/3× needed for design — implementation handles DPR).
- **Tablet:** iPad Air (834×1112).
- **Desktop:** 1920×1080 and 1280×800.

For critical surfaces, also provide:

- **Landscape mobile** (844×390) — call screens, video viewer.
- **Dark mode** — every surface.

---

## Section 4 — Complete screen inventory

Each screen lists:
- **Purpose**: one sentence.
- **Layout**: mobile / tablet / desktop.
- **States**: the state matrix.
- **Copy**: exact strings where they matter.
- **Notes**: special considerations.

Screens marked `[DEFERRED]` are v1.1 or v2. Design for context awareness but do not include in v1 delivery.

---

### 4.1 Authentication gate

The auth gate is a **separate static page** (`index.html`). It's shown before the app. It loads the same design system but only the auth surfaces.

#### 4.1.1 Login view

**Purpose:** a returning user signs in.

**Layout (all breakpoints):**
- Centered card on a light `--surface-0` background.
- Card max-width 400px, centered vertically and horizontally.
- Above card: brand logo + "Atoll Chat" title.
- Below card: subtle footer text ("Self-hosted · End-to-end encrypted" or similar).

**Card content:**
- Title: "Sign in"
- Subtitle: "Welcome back"
- Username field
- Password field
- Primary "Sign in" button (full width)
- Links row: "Create an account" · "Lost access? Use a recovery code"
- `[DEFERRED]` Biometric login button (only shows if enrolled; `[DEFERRED]` to Phase P)

**States:**

| State | Visual |
|---|---|
| Idle | Standard form |
| Validating | Submit button becomes loading spinner |
| Error | Red inline error below password field ("Invalid username or password") |
| Rate-limited | Submit disabled with countdown ("Try again in 2 minutes") |
| Network error | Inline error ("Could not reach the server. Check your connection.") |

**Copy (exact):**
- Title: `Sign in`
- Subtitle: `Welcome back`
- Username placeholder: `Username`
- Password placeholder: `Password`
- Primary: `Sign in`
- Link 1: `Create an account`
- Link 2: `Lost access? Use a recovery code`
- Error invalid: `Invalid username or password`
- Error rate-limited: `Too many attempts. Try again in {minutes} minutes.`
- Error network: `Could not reach the server. Check your connection.`

#### 4.1.2 Register view — mode selection

**Purpose:** a new user chooses how to pick a username.

**Layout:**
- Same centered card.
- Title: "Create your account"
- Shared fields: invite code, then ALTCHA proof-of-work widget.
- Immediately below ALTCHA and directly above the username-related fields: segmented control `Choose your own` | `Generate one`.
- Below the segmented control, the appropriate mode's fields.

**Mode: Choose your own** (default)

**Fields:**
- Invite code input (8-character format, uppercase)
- ALTCHA proof-of-work widget
- Segmented control with `Choose your own` active
- Username input
- Display name input
- Password input
- "Create account" primary button
- Footer: "Already have an account? Sign in"

**Mode: Generate one**

**Fields:**
- Invite code
- ALTCHA widget
- Segmented control with `Generate one` active
- Theme picker: two large toggle cards — **Ocean** | **Forest**. Ocean = blue-green gradient with wave motif. Forest = deep green with leaf motif.
- 5 generated candidate rows (each is a radio button with a username like `coral-dolphin-lagoon-4729`)
- "Reroll" secondary button
- Display name input
- Password input
- "Create account" primary button

**States for ALTCHA widget:**

| State | Visual |
|---|---|
| Loading | Spinner + "Verifying..." |
| Ready | Checkbox with "I'm not a robot" |
| Solved | Green check + "Verified" |
| Error | Red text + "Retry" button |

**Copy (exact):**
- Title: `Create your account`
- Segmented control: `Choose your own` / `Generate one`
- Invite label: `Invite code`
- Username: `Username`
- Display name: `Display name`
- Password: `Password`
- Theme picker: `Ocean` / `Forest`
- Generate candidates section header: `Suggested usernames`
- Reroll: `Reroll`
- Primary: `Create account`
- ALTCHA checking: `Verifying...`
- ALTCHA ready: `I'm not a robot`
- ALTCHA solved: `Verified`
- ALTCHA error: `Verification failed. Try again.`
- Footer: `Already have an account? Sign in`

#### 4.1.3 Register view — generated username save screen

**Purpose:** force the user to save their generated username before proceeding.

**Critical design constraint:** this screen is the last chance to save the username. It must feel important without being scary.

**Layout:**
- Full-screen surface (all breakpoints).
- Warning banner at the top: yellow/amber background, warning icon, copy: **"This is the only time you'll see this username. Save it now — it cannot be recovered."**
- Large central display of the username: 32px, bold, monospace, letter-spacing 1px.
- Row of actions below: `[Copy]` `[Download .txt]` — each with icon.
- Then a divider.
- Below: confirmation input field. Label: **"Type the last two words to confirm you've saved it."**
  - Placeholder: `e.g., lagoon-4729`
- Bottom: "Continue to app" primary button, **disabled** until:
  1. User has clicked Copy OR Download, AND
  2. Confirmation input matches the last two words.

**States:**

| State | Visual |
|---|---|
| Both actions pending | Continue disabled; helper text visible |
| Copy clicked | Copy button becomes checkmark briefly; state persists |
| Download clicked | Download button becomes checkmark; state persists |
| Confirm typed correctly | Continue button enables (accent color) |
| Confirm typed incorrectly | Red error below input |

**Copy (exact):**
- Warning: `This is the only time you'll see this username. Save it now — it cannot be recovered.`
- Copy button: `Copy`
- Download button: `Download .txt`
- Confirm label: `Type the last two words to confirm you've saved it`
- Confirm placeholder: `e.g., lagoon-4729`
- Confirm error: `That doesn't match. Check your saved file.`
- Continue button: `Continue to app`

#### 4.1.4 Recovery code display

**Purpose:** show recovery codes after registration. Shown once, downloaded, then confirmed.

**Layout:**
- Full-screen.
- Title: "Save your recovery codes"
- Warning paragraph: "These codes are shown only once. If you lose them and forget your password, you will lose access to your account."
- 8-code list in a **2×4 grid**, each code a monospace 16-char string with a copy affordance on hover/tap.
- Below: `[Download all codes]` primary button, `[Copy all]` secondary.
- Divider.
- Confirmation prompt: "Type the 3rd code to confirm you've saved them."
- Confirmation input (single line, monospace).
- "Continue to app" button, disabled until confirmation matches.

**Copy (exact):**
- Title: `Save your recovery codes`
- Warning: `These codes are shown only once. If you lose them and forget your password, you will lose access to your account.`
- Download: `Download all codes`
- Copy all: `Copy all`
- Confirm prompt: `Type the 3rd code to confirm you've saved them`
- Confirm error: `Code doesn't match. Check your download.`
- Continue: `Continue to app`

#### 4.1.5 Recovery view

**Purpose:** reset the account using a recovery code.

**Layout:** same centered card as login.

**Fields:**
- Username
- Recovery code
- New password
- Confirm new password
- Primary "Recover account" button
- Footer: "Remembered your password? Sign in"
- Warning note: "Recovering will log you out of all other devices."

**States:** same as login (idle, validating, error, rate-limited, network).

**Copy (exact):**
- Title: `Recover your account`
- Subtitle: `Enter your username and one of your recovery codes.`
- Primary: `Recover account`
- Password error: `Passwords do not match`
- Warning: `Recovering your account will log you out of all other devices.`
- Footer: `Remembered your password? Sign in`

#### 4.1.6 Auth error states (shared)

| Error | Card title | Card subtitle | Action button |
|---|---|---|---|
| Account disabled | `Account disabled` | `This account has been disabled by an administrator.` | (none — no action) |
| Account deleted | `Account deleted` | `This account no longer exists.` | `Start over` (returns to login) |
| Network unreachable | (inline on form) | — | — |

#### 4.1.7 Server / instance selection

**Purpose:** choose which Atoll island instance the client connects to before signing in, and change it later from Settings. This is a v1 requirement (V2-209), not a Stitch hallucination.

**Layout (all breakpoints):**
- Entry screen: a small "Server / instance" affordance on the login card, opening a modal sheet.
- Modal: current instance card (host, status), server address/domain field with validation, saved & popular instances list, connect action, and reset-to-default action.
- Settings: a "Server / instance" row under Account/Chats that reopens the same modal.

**States:**

| State | Visual |
|---|---|
| Unconfigured | Default instance (`atoll.chat`) preselected; connect action enabled |
| Current instance | Active card with instance host and online/offline badge |
| Invalid address | Inline error below the domain field; connect disabled |
| Connecting | Connect button shows spinner |
| Switching | Confirmation that local data belongs to the previous instance |
| Offline | Instance reachable state shown as offline; connect still allowed |

**Copy (exact):**
- Title: `Change chat location`
- Field label: `Server address or Domain`
- Connect: `Connect & Continue`
- Reset: `Reset to Default`
- Switching warning: `Changing instance switches to a different local database.`

**Notes:**
- Reference export: [`stitch/mobile/4.1.7-instance-selection.png`](stitch/mobile/4.1.7-instance-selection.png).
- "SERVER SETUP", scan-QR and enterprise hub names in the export are illustrative only.
- Web clients show the entry affordance at the bottom of the login card; native clients may promote it to a top-level setup step.

---

### 4.2 Messenger shell

The app after login. All screens in this section live inside the shell (rail + panels or single column + bottom nav).

#### 4.2.1 Messenger shell — chrome only

**What the shell provides:** the frame around every detail screen. The shell itself is not a screen, but its chrome is part of every screen.

**Desktop chrome:**
- Left rail (64px): icons + labels for Chat, Calls, Settings. Current rail highlighted with accent left border. Notification badges as small pills in the top-right of each icon.
- Top of rail: user avatar (opens profile menu).
- Bottom of rail: no content (settings is a rail item).
- Panels have no visible border between them; separated by `--divider` line.

**Tablet chrome:**
- No rail. Bottom nav with 5 items, each 20% width. Active item: accent color + label. Inactive: muted color, icon only.

**Mobile chrome:**
- Bottom nav with 5 items (same as tablet but with safe-area bottom inset).
- Header: back arrow (or ✕ for modals), page title, contextual actions (decline, search, phone, more). Header height 56px + safe-area-top.

**Mobile header states:**
- **List view:** no back arrow. Title is the rail's name ("Chats"). Right side: "+ new chat" icon.
- **Detail view:** back arrow on left. Title is the item's name (room name, settings section name, media). Right side: contextual actions.

#### 4.2.2 Conversation list

**Purpose:** browse rooms, open threads.

**Layout (desktop — Panel 2):**

```
┌──────────────────────────────┐
│ [Search rooms…]      [+]     │ ← Header (56px)
├──────────────────────────────┤
│ ┌────────────────────────┐   │
│ │ 👤 Room Name     14:32 │   │ ← Row (72px)
│ │    Last message…     2 │   │
│ └────────────────────────┘   │
│ ┌────────────────────────┐   │
│ │ 👤 Another room   13:11│   │
│ │    Last message       │   │
│ └────────────────────────┘   │
│                              │
└──────────────────────────────┘
```

**Layout (mobile):** full-width list. Header has title "Chats" and `+` button. No search field (v1).

**Row anatomy:**

| Position | Content |
|---|---|
| Left (48×48) | Avatar (single for 1:1, composite grid for groups of 3+) |
| Top-left | Room name (bold if unread) |
| Top-right | Timestamp (14:32 today, Mon this week, 12/03 older) |
| Bottom-left | Preview text (message, "📷 Photo", "🎤 0:15", typing indicator) |
| Bottom-right | Unread badge or mute icon |

**Row states:**

| State | Visual |
|---|---|
| Default | Surface-0 background, muted preview |
| Unread | Bold name, accent timestamp, badge on right |
| Active (selected) | Surface-1 background, accent left border |
| Muted | Bell-slash icon top-right |
| Mention unread | Red `@` pill badge (overrides mute) |
| Typing | Preview shows "{name} is typing…" |
| Draft | Preview shows `Draft: ...` in muted italic |

**Empty states:**

| Condition | Content |
|---|---|
| No rooms (new user) | Icon (chat), "No chats yet", body "Create a room or join with an invite link.", "Create room" primary button |
| No rooms (search) `[DEFERRED]` | — |
| Load error | Warning icon, "Couldn't load your chats", "Try again" button |

**Row preview rules (exact mapping):**

| Message type | Preview |
|---|---|
| Text | `{sender}: {text}` or `You: {text}` |
| Image | `{sender}: 📷 Photo` |
| Video | `{sender}: 📹 Video` |
| Voice | `{sender}: 🎤 {duration}` |
| Document | `{sender}: 📎 {filename}` |
| Sticker | `{sender}: Sticker` |
| Tombstone | Falls back to previous non-tombstoned message |
| System message | Falls back to previous message |

**Copy (exact):**
- Header title: `Chats`
- Empty icon: chat circle
- Empty title: `No chats yet`
- Empty body: `Create a room or join with an invite link.`
- Empty action: `Create room`
- Error title: `Couldn't load your chats`
- Error action: `Try again`

#### 4.2.3 Message thread

**Purpose:** read and send messages in a room.

**Layout (desktop — Panel 3):**

```
┌──────────────────────────────────────────┐
│ Room Name    [📞] [🎧] [⋯]              │ ← Header (56px)
├──────────────────────────────────────────┤
│                                          │
│              ── Today ──                 │ ← Sticky date separator
│                                          │
│  ┌──────────┐                            │
│  │ Hi Alice │                  10:23     │ ← Incoming bubble
│  └──────────┘                            │
│                            ┌──────────┐  │
│                  10:24     │ Hi Bob!  │  │ ← Own bubble
│                            └──────────┘  │
│                            [Read]        │
│                                          │
│ ─────────────────────────────────────── │ ← New messages divider
│                                          │
│  ┌──────────┐                            │
│  │ Hi again │                  10:31     │
│  └──────────┘                            │
│                                          │
├──────────────────────────────────────────┤
│ [＋] [😊] [🔊] [ Message…       ] [🎤/➤]│ ← Composer
└──────────────────────────────────────────┘
```

**Layout (mobile):** same structure, full-width.

**Message bubble anatomy (own vs incoming):**

**Own messages (right-aligned):**
- No avatar
- Bubble: `--bubble-outgoing` background (accent-500), `--text-inverse` text
- Bubble max-width: min(75%, 600px)
- Radius: 18px (or 4px on tail corner if grouped)
- Timestamp inside bubble, bottom-right, small, muted-on-outgoing
- Read receipt below bubble or inside (see §4.3.3)

**Incoming messages (left-aligned):**
- Avatar on left, aligned to bottom of group
- Sender name above bubble on first of group
- Bubble: `--bubble-incoming` background (surface-1), `--text-primary`
- Same radius rules

**Grouping rules (5-minute window):**

| Position | Avatar | Sender name | Radius |
|---|---|---|---|
| First in group | Yes | Yes | Full 18px |
| Middle in group | No | No | 4px on top + bottom corners (all 4 = 4px) |
| Last in group | No | No | Bottom corners 18px, top corners 4px |
| Only in group | Yes | Yes | Full 18px |

**States per message:**

| State | Visual |
|---|---|
| Sent | Timestamp only |
| Sending | Clock icon top-right of bubble |
| Queued | Clock icon (lighter) |
| Read | "Read N" text next to timestamp (own messages only) |
| Failed | Red circular-arrow icon, tappable to retry |
| Edited | Small "edited" label after timestamp |
| Tombstone | Muted pill: "This message was deleted." |
| Local message | Right-aligned, accent-tinted, faded opacity, "Only you can see this" label |

**Interactions:**
- **Desktop:** hover bar over bubble with quick actions: react, reply, edit (if permitted), overflow menu.
- **Mobile:** long-press opens context menu.
- **Desktop:** right-click opens context menu.
- **Swipe-right (mobile):** reply gesture, 80px threshold.

**Message content types to design:**

| Content type | Layout |
|---|---|
| Text only | Single bubble |
| Text with markdown | Bold/italic/etc rendered |
| Image | Bubble with square thumbnail, tap to open viewer |
| Video | Bubble with thumbnail + play icon + duration badge |
| Audio/voice | Bubble with waveform + play button + duration |
| Document | Bubble with file icon + filename + size |
| Multi-attachment (2–5) | Grid layout per §4.2.8 |
| Reply quote | Parent quote bar above content |
| With reactions | Reaction chips below bubble |
| Mention | Accent pill inside text |
| Kiko (v2) `[DEFERRED]` | — |
| Bot (v2) `[DEFERRED]` | — |

**Message thread states:**

| State | Visual |
|---|---|
| Loading (initial) | 5–6 skeleton bubbles (alternating left/right) |
| Populated | Full thread |
| Empty (new room) | Centered content: "This is the beginning of the room." |
| MLS pending | "Setting up encryption…" with spinner |
| Error | Warning icon + "Couldn't load messages" + "Retry" |

**Scroll behaviors:**
- Pinned at bottom: auto-follow new messages when within 80px of bottom.
- Scrolled up: new messages don't auto-scroll; scroll-to-bottom button appears (see below).
- Load older: prepend on scroll to top; anchor to bottom doesn't shift.
- Scroll-to-bottom FAB: circular button, 48px diameter, bottom-right, glass background, shows badge if unseen count > 0. Displays "Jump to latest" if no unseen, or "{n} new" if unseen.

**New messages divider:**
- Horizontal line with "New messages" pill in center.
- Shown at last-read position on room open if unread.
- Hides when scrolled past.

**Date separator:**
- Horizontal line with centered pill: "Today", "Yesterday", or "March 5, 2026".
- Sticky at top of viewport while scrolling through that day's messages.

**The thread header:**

Desktop: `[Room Name] [sticky] [headphones icon] [search icon] [phone icon] [⋯ overflow]`
- Headphones icon: session icon. Count badge (total participants) when active.
- Search: opens in-thread search `[DEFERRED]`.
- Phone: initiates voice call.
- Overflow: opens room menu.

Mobile: `[← ] [Room Name] [phone] [headphones] [gear]`
- Back arrow: returns to list.
- Phone: initiates call.
- Headphones: session list.
- Gear: room settings.

#### 4.2.4 Composer

**Purpose:** input and send messages.

**Layout:**

```
[＋] [😊] [🔊]  [ Message…          ]  [🎤/➤]
└─ attach  emoji  TTS     input                send
```

**Mobile:** same, but input is a taller textarea, and safe-area-inset-bottom is added.

**Elements:**

| Element | Function | Visual |
|---|---|---|
| `＋` | Attachment picker | Outlined icon, 44×44 tap target |
| `😊` | Emoji/sticker picker | Same |
| `🔊` | TTS toggle | Muted when off, accent when on |
| Text input | Message composition | Auto-grow (1-6 lines), no border |
| `🎤` / `➤` | Mic (empty) / Send (has content) | Filled circle when send; outlined mic when empty |

**Composer states:**

| State | Visual |
|---|---|
| Empty | Mic icon on send button |
| Has text | Send icon (arrow) on send button, accent-colored |
| Reply preview visible | Reply bar above composer: quoted sender + snippet + ✕ |
| Attachment preview visible | Preview strip above composer with thumbnails + ✕ per item + caption input |
| Editing | Banner above composer: "Editing message" + original text preview + ✕ |
| Sending message | Send button shows loading spinner |
| Slash typed | Slash palette opens above composer |

**Composer extensions (from installed extensions):**

- Above composer strip (`chat.composer.above` slot)
- Attachment picker menu items (`chat.composer.attachMenu` slot)
- Leading element (`chat.composer.leading` slot)
- Trailing element (`chat.composer.trailing` slot)

These are extension slots — do not design extension content, but design the slot layout.

**Copy (exact):**
- Input placeholder: `Message...`
- Reply to: `Replying to {name}`
- Editing banner: `Editing message`

---

### 4.3 Message composer surfaces (sub-screens and overlays)

#### 4.3.1 Attachment picker (dropdown)

Triggered by `＋`. Opens a `dropdown` floating surface anchored to the `＋` button.

**Items:**
- 📷 Photo
- 📹 Video
- 📎 File
- 📸 Camera (mobile only)

Each item: icon + label, 48px height.

#### 4.3.2 Slash command palette

**Purpose:** discover and execute slash commands.

**Trigger:** typing `/` at position 0.

**Layout:**
- Desktop: drop-up above composer, left-aligned, max-width 480px.
- Mobile: bottom sheet above keyboard, full width minus safe area.
- Never covers the composer input.

**Anatomy:**

```
┌─────────────────────────────────────┐
│ CORE                                 │ ← Sticky group header
├─────────────────────────────────────┤
│ /help                                │
│ List every available command         │
│                             [core]  │
├─────────────────────────────────────┤
│ /status                              │
│ Connection, encryption, sync state   │
│                             [core]  │
├─────────────────────────────────────┤
│ THIS ROOM'S EXTENSIONS               │ ← Sticky group header
├─────────────────────────────────────┤
│ /roll                                │
│ Roll dice                            │
│                              [ext]  │
└─────────────────────────────────────┘
```

**Row anatomy:**
- Left: `/command-name` (16px monospace, weight 500)
- Below: description (14px, muted)
- Right: source tag (chip: "core", "ext", "bot", "session")
- Indicator: `›` if the command has subcommands

**States:**

| State | Visual |
|---|---|
| Open, unfiltered | All commands, grouped |
| Filtering | Matching rows; non-matching hidden |
| No matches | Centered text: "No commands match" + "Try /help for all commands" |
| Subcommand | Parent command's subcommands replace the list; back arrow indicator |
| Dismissed | Palette closes; typed text remains |

**Active row:** accent background on hover, accent left border if keyboard-selected.

**Empty state:**
- Icon: magnifier
- Title: `No commands match`
- Body: `Try /help to see all available commands`

#### 4.3.3 Attachment preview screen

**Purpose:** review, edit caption, and send attachments before publishing.

**Triggered by:** selecting files in the attachment picker.

**Layout:**

```
┌──────────────────────────────────────────┐
│ [✕]  Attachments (3 of 10)              │ ← Header
├──────────────────────────────────────────┤
│                                          │
│  ┌────┐ ┌────┐ ┌────┐ ┌────┐            │ ← Thumbnail strip (horizontal scroll)
│  │img │ │img │ │img │ │img │            │
│  │ 1  │ │ 2  │ │ 3  │ │ 4  │            │
│  └────┘ └────┘ └────┘ └────┘            │
│                                          │
│  [Caption input                        ] │
│                                          │
├──────────────────────────────────────────┤
│ [Cancel]                       [Send]    │
└──────────────────────────────────────────┘
```

**Thumbnail states:**

| State | Visual |
|---|---|
| Pending | Gray placeholder |
| Transcoding | Thumbnail + circular progress ring overlay |
| Uploading | Thumbnail + linear progress bar at bottom |
| Ready | Thumbnail + checkmark |
| Failed | Red border + retry icon |

**Send button behavior:**
- Disabled if any attachment is processing.
- When clicked while attachments processing: shows "Waiting for uploads…" text.
- When all ready: enabled.

#### 4.3.4 P2P member picker

**Purpose:** choose online members to receive a P2P file transfer (file exceeds room limit).

**Triggered by:** attempting to attach a file larger than `effective_max_file_size_bytes`.

**Layout:** modal.

```
┌──────────────────────────────────────┐
│ Send file to specific members        │
│                                       │
│ This file is larger than the room   │
│ limit (128 MB). Send directly to    │
│ online members.                      │
│                                       │
│ ┌─────────────────────────────────┐ │
│ │ 📄 video.mp4                    │ │
│ │ 145 MB                          │ │
│ └─────────────────────────────────┘ │
│                                       │
│ ☑ Alice (online)                     │
│ ☐ Bob (offline)                      │
│ ☑ Carol (online)                     │
│                                       │
│ 2 members are offline and cannot    │
│ receive this file.                   │
│                                       │
│ [Cancel]                    [Send]   │
└──────────────────────────────────────┘
```

**Copy (exact):**
- Title: `Send file to specific members`
- Subtitle: `This file is larger than this room's upload limit ({maxSize}). Send directly to online members.` — `maxSize` is the room-clamped bucket ceiling (128 MiB by default), not `effective_max_file_size_bytes`.
- Offline note: `{count} members are offline and cannot receive this file.`
- Cancel: `Cancel`
- Send: `Send`

---

### 4.4 Message thread overlays

#### 4.4.1 Message context menu

**Triggered by:** right-click (desktop), long-press (mobile).

**Layout:** popover at cursor position.

**Items:**

| Item | Icon | Condition |
|---|---|---|
| Copy | clipboard | Always |
| Reply | reply-arrow | Always |
| React | smile | Always |
| Edit | pencil | Own message, within 15 min |
| Show original | history | Message is edited |
| Delete for me | trash | Always |
| Unsend | trash-circle | Own message, within 24h |
| Remove | trash (danger) | Owner in Discord mode |
| Read aloud | speaker | Always |

#### 4.4.2 Message hover bar (desktop only)

**Triggered by:** hovering over a message.

**Layout:** compact floating bar above or beside bubble.

**Items:** React | Reply | Edit (if permitted) | Overflow

#### 4.4.3 Edit history sheet

**Triggered by:** "Show original" in the context menu.

**Layout:** sheet (mobile) or modal (desktop).

**Content:**
- Title: "Edit history"
- Vertical timeline of versions:
  - Version label ("Original", "Edit 1", "Edit 2")
  - Relative timestamp
  - Text content
  - "Current" badge on the latest

#### 4.4.4 Reactions picker

**Triggered by:** React action.

**Layout:** small floating picker with emoji grid, positioned near the message bubble.

Same emoji picker component as the composer but without the sticker tab.

---

### 4.5 Room management surfaces

#### 4.5.1 Create room modal

**Purpose:** create a new room.

**Layout:** modal (mobile: full-screen sheet).

**Steps:**

1. **Add members**
   - Search field: "Add members by username"
   - Below: list of selected members (chips with avatars, remove X on each)
   - Below: username lookup results (as user types)

2. **Customize room** (only if 3+ members, expanded disclosure by default at 5+)
   - Room name input
   - Room avatar upload (circular crop)
   - Skip customization option

3. **Create button** (primary, bottom)

**Copy (exact):**
- Title: `Create room`
- Member search placeholder: `Add members by username`
- Customize label: `Customize room`
- Room name label: `Room name`
- Create: `Create room`

#### 4.5.2 Member list

**Purpose:** view and manage room members.

**Layout:** list within room settings, or dedicated screen.

**Row anatomy:**
- Avatar (40×40)
- Display name + nickname override (if user set one)
- Role chip: `Owner`, `Moderator`
- Overflow menu: Kick (if permitted), View safety number, View KT badge

**Sections:**
- **Owners** (sticky header)
- **Moderators** (sticky header)
- **Members** (sticky header)
- **Bots** (sticky header) `[DEFERRED]`

**"Add member" button** at the top of the list.

#### 4.5.3 Invite modal

**Purpose:** generate and share a room invite.

**Layout:** modal.

**Content:**
- Title: "Invite to {roomName}"
- QR code (200×200 centered)
- Link field (read-only, tap to copy) + Copy button
- Share button (native share sheet)
- Expiry text: "Expires in 7 days"
- Regenerate link button (secondary, danger)

**Copy (exact):**
- Title: `Invite to {roomName}`
- Copy: `Copy`
- Share: `Share`
- Expiry: `Expires in {days} days`
- Regenerate: `Regenerate link`

#### 4.5.4 Room settings drawer

**Purpose:** room-level configuration.

**Layout:**
- Desktop: off-canvas drawer sliding in from the right within Panel 3. Width `min(480px, 40%)`. No backdrop.
- Tablet: side sheet.
- Mobile: full-screen modal.

**Sections:**

1. **Profile block** (always expanded)
   - Room avatar (tappable to change for owner)
   - Room name (tappable to edit for owner)
   - **E2EE badge** below name: shield icon + "End-to-end encrypted"

2. **Customize chat** (per-user, collapsed by default)
   - Theme (v1.1 deferred)
   - Edit nicknames (opens nicknames editor)

3. **Members** (always visible)
   - "View all members" → opens member list
   - "Add members"
   - "Invite via link"

4. **Notifications** (per-user, collapsed)
   - Mute: Off / 1 hour / 8 hours / 24 hours / Forever
   - Sound: default toggle
   - Vibration: default toggle

5. **Privacy** (per-user, collapsed)
   - Read receipts toggle
   - Typing indicators toggle

6. **Media & Storage** (per-user, collapsed)
   - Auto-download photos
   - Auto-download videos
   - Auto-download documents
   - Storage used (formatted)
   - Clear cache

7. **Retention & Limits** (owner only, collapsed)
   - Message retention (with preview)
   - Max file size override

8. **Moderation** (owner only, Discord mode, collapsed)
   - Moderation mode toggle

9. **Danger Zone** (owner only)
   - Transfer ownership
   - Delete room (danger, type-to-confirm)

10. **Leave room** (all members)
    - Leave room (danger, single-confirm)

**1:1 rooms** — replace Members + Invites with "This conversation" section: Block, Delete chat.

**Row anatomy:**
- Icon circle (40×40, accent-tinted background)
- Label
- Value (right-aligned, muted)
- Chevron or toggle

**Copy (exact):**
- Title: `{roomName}`
- E2EE badge: `End-to-end encrypted`
- Section headers: `Customize chat`, `Members`, `Notifications`, `Privacy`, `Media & storage`, `Retention & limits`, `Moderation`, `Danger zone`, `Leave room`
- Leave row: `Leave room`
- Delete row: `Delete room`

#### 4.5.5 Nicknames editor

**Purpose:** set per-room aliases for members.

**Layout:** sheet.

**Content:**
- Title: "Edit nicknames"
- List of members with a text input for each nickname
- The input shows the current nickname (or display name as placeholder)
- Save button (fixed at bottom)

#### 4.5.6 Room transfer flow

**States:**

1. **Owner initiates:** modal with member picker → confirm
2. **Waiting state (owner):** "Waiting for {name} to accept…" + Cancel button
3. **Received (recipient):** modal "You've been asked to own this room. Accept?" with Accept/Decline
4. **Accepted:** both sides see a toast "Ownership transferred"
5. **Cancelled:** both sides see a toast "Transfer cancelled"

#### 4.5.7 Delete room modal

**Purpose:** destructive action.

**Layout:** centered modal.

**Content:**
- Title: "Delete room"
- Warning: "This will delete the room for everyone. This cannot be undone."
- Type-to-confirm input: "Type {roomName} to confirm"
- Buttons: Cancel | Delete (danger, disabled until typed correctly)

---

### 4.6 Curation views

Extension-provided rail entries and surfaces for browsing shared media, documents, and links.

#### 4.6.1 Media grid

**Purpose:** browse all photos and videos shared in rooms.

**Layout:**

- Desktop: 3-column flush grid, 240px+ columns, with date grouping headers.
- Tablet: 3-column.
- Mobile: 3-column (smaller cells).

**Tile anatomy:**
- Square aspect ratio (1:1)
- Image or video poster frame, `object-fit: cover`
- Video overlay: small play icon + duration badge bottom-right
- Hover/long-press: subtle zoom + play icon enlarges

**Inline video preview:**
- Desktop: hover 250ms → muted looped preview (first 2–3 chunks decrypted)
- Mobile: long-press 250ms → same
- Reduced motion: disabled

**Date group headers:** "Today", "Yesterday", "March 5, 2026" — sticky.

**Empty state:**
- Icon: gallery
- Title: `No media yet`
- Body: `Photos and videos shared in your chats will appear here.`

**No search filter** `[DEFERRED]` — v1.1.

#### 4.6.2 Documents list

**Purpose:** browse shared documents.

**Row anatomy:**
- Left: file icon (colored by type — see §5.4 icon mapping)
- Content: filename (truncated with ellipsis), size, sender name
- Right: date

**Row layout:** 64px height, `surface-0` background, hover to `surface-1`.

**Date group headers:** same as media grid.

**Empty state:**
- Icon: document
- Title: `No documents yet`
- Body: `Files shared in your chats will appear here.`

#### 4.6.3 Links list

**Purpose:** browse shared links.

**Row anatomy:**
- Left: favicon (24×24) with fallback domain initial
- Content: page title (2 lines max), domain, sender name
- Right: date

**Empty state:**
- Icon: link
- Title: `No links yet`
- Body: `Links shared in your chats will appear here.`

#### 4.6.4 Media viewer

**Purpose:** full-screen image/video viewing.

**Layout:** full-screen overlay.

**Anatomy:**

```
┌──────────────────────────────────────────────┐
│ [← ] 3 of 47  [↓] [↗] [⋯]                   │ ← Top bar (glass)
│                                              │
│                                              │
│          ┌─────────────────┐                 │
│          │                 │                 │
│          │     IMAGE       │                 │
│          │                 │                 │
│          └─────────────────┘                 │
│                                              │
│                                              │
│  ┌──┐ ┌──┐ ┌──┐ ┌──┐ ┌──┐ ┌──┐ ┌──┐        │ ← Thumbnail strip
│  │  │ │  │ │██│ │  │ │  │ │  │ │  │        │
│  └──┘ └──┘ └──┘ └──┘ └──┘ └──┘ └──┘        │
└──────────────────────────────────────────────┘
```

**Interactions:**
- Swipe horizontal: previous/next image (mobile)
- Arrow keys: previous/next (desktop)
- Hover arrows: left/right (desktop)
- Swipe down at 1×: dismiss (mobile)
- Pinch/scroll: zoom (1× to 5×)
- Drag when zoomed: pan
- Tap thumbnail: jump to that item
- Escape: dismiss

**Top bar actions:** back, counter (N of M), download, share, overflow (View in chat, Delete if owner, Info).

**Thumbnail strip:** bottom, scrollable, ~60px tall thumbnails, current highlighted with accent border, virtualized for long lists.

#### 4.6.5 Document detail

**Purpose:** preview and act on a document.

**Layout:** split view on desktop (preview + metadata sidebar), full-screen on mobile.

**Preview by type:**

| Type | Preview |
|---|---|
| PDF | Inline `<embed>` reader |
| Image-as-doc | Rendered image |
| Video-as-doc | Video player |
| Audio-as-doc | Audio player |
| Text | Monospace plain text |
| Code | Syntax highlighted |
| Office / Archive / Unknown | File card with "Open in app" |

**Actions bar:**
- Open in app
- Share
- Download
- View in chat
- Delete (if owner)

#### 4.6.6 Link detail

**Purpose:** view OG preview and open link.

**Layout:** similar to document detail.

**Content:**
- Large OG image at top (or placeholder with domain initial)
- Title (2xl)
- Description
- "Open in browser" primary button
- Info section: "Shared by {name} · in {roomName} · {date}"
- Message context card with "View in chat"

---

### 4.7 Calls

Voice and video calling, mobile-first.

#### 4.7.1 Pre-call preview

**Triggered by:** tapping phone icon in room header.

**Layout:** full-screen modal.

**Anatomy:**

```
┌──────────────────────────────────────┐
│                                       │
│        [Room Avatar]                  │
│                                       │
│        Alice + Bob                    │
│        Voice call                     │
│                                       │
│                                       │
│   [🎤]  [📷]  [🔊]                   │
│                                       │
│   [Cancel]         [Call]             │
└──────────────────────────────────────┘
```

**Elements:**
- Room avatar (large)
- Room name
- Call type label ("Voice call" or "Video call")
- Toggle row: mic (on/off), camera (on/off), speaker (on/off)
- Cancel + Call buttons

**Video mode:**
- Self-view preview appears above the room avatar (or replaces it)
- Camera permissions requested on first toggle

#### 4.7.2 Incoming call screen

**Triggered by:** incoming call while app foregrounded.

**Layout:** full-screen overlay.

**Anatomy:**

```
┌──────────────────────────────────────┐
│                                       │
│        [Caller Avatar]                │
│                                       │
│        Alice                          │
│        Design Team                    │
│        Incoming voice call            │
│                                       │
│                                       │
│   [Decline]        [Accept]           │
│                                       │
│         [Message]                     │
└──────────────────────────────────────┘
```

**Elements:**
- Large caller avatar
- Caller name
- Room name
- Call type ("Incoming voice call" / "Incoming video call")
- Decline (red) + Accept (green) buttons
- "Message" button below (sends canned "Can't talk right now")

**Ringtone:** plays; respects silent mode.

**Timeout:** auto-declines at 30s.

#### 4.7.3 In-call screens (4 variants)

**Voice 1:1:**
- Centered large profile (caller's avatar, 120×120), using the locked avatar tokens rather than an example colour
- Caller name, call duration below
- Six-bar waveform under the duration, subtly animated while speaking; animation disabled by `prefers-reduced-motion`
- Controls at bottom: mute, speaker, video (to switch), minimize, end

**Voice group (3+):**
- Grid of participant profiles (up to 9)
- Each shows: avatar, name, mic indicator (muted/unmuted)
- Active speaker has green ring
- Controls at bottom

**Video 1:1:**
- Remote video fills screen (16:9 aspect)
- Self-view PiP in corner (draggable, 100×150)
- Controls overlaid at bottom
- Controls fade after 3s of inactivity (video only)

**Video group (3+):**
- Grid of participant tiles (2×2 to 3×2)
- Self-view PiP in corner
- Toggle between grid and focus view (active speaker large + filmstrip)
- Controls at bottom

**Call controls (shared):**
- Mic toggle
- Speaker toggle
- Video toggle
- Minimize (to PiP)
- End call (red)

#### 4.7.4 Minimized call (PiP)

**Layout:** floating window (desktop), native PiP (mobile).

**Desktop PiP:**
- 200×120 floating window, draggable
- Remote video visible (or participant profile if voice)
- Small overlay: name, duration
- Controls overlay: mute, expand, end
- Persists across navigation

**Mobile:** native OS PiP.

#### 4.7.5 Call history

**Layout:** list within `core.calls` rail.

**Row anatomy:**
- Avatar (composite for groups)
- Room name
- Direction icon (↓ incoming, ↑ outgoing, ↓ with red slash = missed)
- Call type ("Voice" / "Video")
- Duration ("3m 42s" or "Missed")
- Date/time

**Date grouping:** sticky headers, same as other lists.

**Empty state:**
- Icon: phone
- Title: `No calls yet`
- Body: `Calls you make or receive will appear here.`

---

### 4.8 Sessions

Persistent voice rooms (or future extension-owned session types).

#### 4.8.1 Session list

**Triggered by:** headphones icon in room header.

**Layout:** bottom sheet (mobile) or popover (desktop).

**Content:**
- Header: "Sessions" + "New session" primary button
- List of session cards:
  - Session icon (emoji or uploaded image)
  - Session name
  - Participant count ("3 people")
  - Join button on the right (or "Joined" state if in)
- Empty state if no sessions

**Copy (exact):**
- Title: `Sessions`
- Create: `New session`
- Empty: `No sessions yet. Create one to start a real-time space.`

#### 4.8.2 Session create sheet

**Layout:** bottom sheet (mobile) or modal (desktop).

**Content:**
- Title: "New session"
- Name input
- Icon picker (emoji picker or upload)
- Description input (optional)
- "Create" primary button

**Confidentiality disclosure:** collapsed disclosure below the create button:
- Summary: "How this works"
- Body: "Session signaling is encrypted so the server cannot read it. It is not confidential from other participants — anyone in this session can decrypt any signal. If you would not share something with everyone in this session, do not send it through session signaling."

#### 4.8.3 Session strip (in-room, active session)

**Purpose:** shows above the thread when a session has participants but the user hasn't joined.

**Layout:** 48px bar above the thread.

```
┌──────────────────────────────────────┐
│ 🎧 The Lounge · 3 people    [Join]   │
└──────────────────────────────────────┘
```

**Element:** headphones icon, session name, participant count, Join button.

**Multiple sessions:** stack vertically or scroll horizontally.

#### 4.8.4 In-session bar

**Purpose:** replaces strip when user has joined.

```
┌──────────────────────────────────────┐
│ 🎧 The Lounge  🎤 🎥 🔊 [Expand] [✕]│
└──────────────────────────────────────┘
```

**Elements:** session name, mic, camera, speaker, expand, leave.

**`?` icon** at the far right opens the confidentiality disclosure.

#### 4.8.5 Session full view

**Layout:** full-screen or large modal.

**Anatomy:**
- Session name at top
- Participant grid (same as call grid)
- Controls at bottom (mic, speaker, camera, screen share `[DEFERRED]`, leave)

---

### 4.9 Settings

#### 4.9.1 Settings shell

**Layout:**
- Desktop: section list in Panel 2, section content in Panel 3.
- Mobile: list of sections. Tapping pushes to full-screen section.

**Sections list** (11 items in v1):
1. Account
2. Privacy
3. Notifications
4. Chats
5. Media & Storage
6. Transcription
7. Read Aloud
8. Calls
9. Appearance
10. Extensions
11. Sign out

**No search bar** in v1 (deferred to v1.1).

**Row anatomy (section list):**
- Icon (24×24, muted color)
- Label
- Chevron right

#### 4.9.2 Account section

**Layout:** vertical list of settings rows.

**Rows:**

| Row | Icon | Value | Action |
|---|---|---|---|
| Profile | user | Display name | Opens profile edit modal |
| Password | lock | — | Opens password change modal |
| Recovery codes | shield-check | `Active` or `Set up` | Opens recovery codes modal |
| Devices | devices | `3 devices` | Opens devices list |
| Biometric unlock | face | Toggle | Enrolls/unenrolls biometric |
| Passkeys `[DEFERRED]` | key | — | — |
| Blocked users | user-x | — | Opens blocked users modal |
| Emergency wipe | trash | — | Opens emergency wipe modal |
| Server / instance | server | Current instance host | Opens §4.1.7 instance selection (V2-209) |

**Section header:** "Account" (sticky).

**Sub-modals:**

**Profile edit:**
- Avatar (tappable to change, circular crop)
- Display name input
- Username (read-only, shown with "Generated" badge if generated)
- Save button

**Password change:**
- Current password
- New password
- Confirm new password
- Submit (danger-style, requires confirmation)
- Warning: "Changing your password will log out all other devices."

**Recovery codes regenerate:**
- Warning: "This will invalidate all existing recovery codes."
- Confirm button
- Shows 8 new codes (same layout as registration)
- Mandatory download + confirm

**Devices list:**
- Rows: device name, platform icon, last seen, current device badge
- Revoke button per device (disabled for current device)

**Blocked users:**
- List of blocked users with unblock action
- "Add blocked user" opens member search

**Emergency wipe:**
- Toggle: "Wipe after N biometric failures"
- N selector (3–50)
- Wipe PIN configuration (set/replace)
- Warning box explaining the behavior

#### 4.9.3 Privacy section

**Rows:**

| Row | Control |
|---|---|
| Read receipts | Toggle (default on) |
| Typing indicators | Toggle (default on) |
| Message preview in notifications | Toggle (default on) |
| Screen lock | Toggle (device-local) |
| Screen lock timeout | Select (1 min, 5 min, 30 min, Immediately) |
| Blocked users | Link |

**Note:** screen lock timeout row only shows when screen lock is on.

#### 4.9.4 Notifications section

**Rows:**

| Row | Control |
|---|---|
| Push notifications | Toggle |
| Sound | Toggle |
| Vibration | Toggle |
| Per-room overrides | Link |
| Muted rooms | Link |

#### 4.9.5 Chats section

**Rows:**

| Row | Control |
|---|---|
| Font size | Select (Small/Medium/Large) |
| Default chat theme | Select (Default only in v1) |
| Enter to send | Toggle (null = platform default) |
| Voice message auto-play | Toggle |
| Voice playback speed | Select (0.5×, 1×, 1.5×, 2×) |
| Draft messages | Toggle |
| Stickers help | Link (external) |

#### 4.9.6 Media & Storage section

**Rows:**

| Row | Control |
|---|---|
| Storage usage | Text (with progress bar if near limit) |
| Clear cached media | Button |
| Auto-download media | Toggle |
| Auto-download documents | Toggle |
| Transcode quality | Select (High/Balanced/Small) |
| Strip metadata | Toggle with warning |
| Max upload size | Read-only text |

**Metadata strip warning:** "Photos contain information like GPS location, camera model, and timestamps. Turning this off will leave that information in the files you upload."

#### 4.9.7 Transcription section

**Rows:**

| Row | Control |
|---|---|
| Auto-transcribe voice messages | Toggle |
| Show transcript below voice messages | Toggle |
| Default mode | Select (Fast, Accurate, Multilingual) |
| Downloaded modes | Link |
| Language | Select (auto-detect default) |

**Downloaded modes modal:** list of installed STT models, each with mode name, model size, languages, delete button.

#### 4.9.8 Read Aloud section

**Rows:**

| Row | Control |
|---|---|
| Read aloud by default | Toggle |
| Voice | Select (list of voices) |
| Speed | Select (0.5× to 2×) |
| Auto-read incoming | Toggle |
| Downloaded voices | Link |
| Download more voices | Button |

**Downloaded voices modal:** similar to STT models.

#### 4.9.9 Calls section

**Rows:**

| Row | Control |
|---|---|
| Default call mode | Select (Voice/Video) |
| Ringtone | Select |
| Video quality | Select (High/Balanced/Small) |
| Show calls tab | Toggle |

#### 4.9.10 Appearance section

**Rows:**

| Row | Control |
|---|---|
| Theme | Select (Light/Dark/Auto) |
| Accent color | Select (Default only in v1) |
| Wallpaper | Link to wallpaper picker |
| Reduced motion | Toggle |
| Sticker animations | Toggle |
| Language | Select (English only in v1) |

**Wallpaper picker:** bundled wallpapers (5–10 presets) + "None" option. Applied on selection.

#### 4.9.11 Extensions section

**Rows:**

| Row | Purpose |
|---|---|
| Installed extensions | List with enable/disable toggle per extension |
| Network permissions | Link per extension |
| Session types | Info list of declared session types |
| Commands | Info list of declared commands |

#### 4.9.12 Sign-out section

**Rows:**

| Row | Danger? | Behavior |
|---|---|---|
| Log out | Normal | Session cleared, data preserved |
| Log out and clear data | Danger | Everything wiped |
| Delete account | Danger | Account deleted, all data wiped |

**Modal confirmations for each:**

**Log out:** "Log out of Atoll Chat?" + Cancel/Log out.

**Log out and clear data:** "This will clear all local data including messages, media, and preferences. This cannot be undone." + Cancel/Clear (danger).

**Delete account:**
- Warning: "This will permanently delete your account. Your messages will be anonymized. This cannot be undone."
- Type username to confirm
- Delete button (danger, disabled until typed correctly)

---

### 4.10 Notifications

#### 4.10.1 In-app banner

**Purpose:** show incoming messages when the user is in the app but not in the current room.

**Layout:** top of detail panel (desktop) or below safe-area-top (mobile).

**Anatomy:**

```
┌──────────────────────────────────────┐
│ [👤] Alice                  [×]      │
│      Hi, are you there?              │
└──────────────────────────────────────┘
```

**Element:**
- Sender avatar (32×32)
- Sender name (bold, weight 500)
- Message preview (1 line, truncated)
- Dismiss X

**Categories affect appearance:**

| Category | Border | Duration |
|---|---|---|
| `message` | Standard | 5s auto-dismiss |
| `mention` | Accent border, "Alice mentioned you" title | 10s auto-dismiss |
| `call` | Red border, phone icon | Never auto-dismiss |
| `member-change` | Muted | 5s auto-dismiss |

**Animation:** slide-down from -100% + fade in on enter, slide-up + fade out on exit, 120ms.

#### 4.10.2 Notification permission prompt `[DEFERRED]`

The OS-level notification prompt is triggered by the app after a pre-prompt modal. Design the pre-prompt:

**Content:**
- Title: "Enable notifications?"
- Body: "Get notified about new messages, mentions, and calls — even when the app is closed."
- Buttons: "Not now" | "Enable"

Shown once, ~24h after first use + activity.

---

### 4.11 Utility surfaces

#### 4.11.1 Toast

**Purpose:** transient feedback.

**Layout:** floating bottom-center (mobile), bottom-right (desktop), above safe areas.

**Anatomy:**
- Icon (variant: success, error, info)
- Message text
- Dismiss (optional)

**Duration:** 3-5s default. Respects screen reader announcement.

#### 4.11.2 Empty states (declarative)

Every list and detail view has an empty state. Use the shared `<empty-message>` component:

- Icon (48×48, muted)
- Title (18px, weight 600)
- Body (14px, muted, optional)
- Action (optional primary button)

Full list of empty states:

| Surface | Icon | Title | Body | Action |
|---|---|---|---|---|
| Room list (new) | chat | No chats yet | Create a room or join with an invite link. | Create room |
| Chat thread (new) | chat | This is the beginning of the room. | — | — |
| Chat thread (MLS pending) | lock | Setting up encryption… | — | — |
| Media | gallery | No media yet | Photos and videos shared in your chats will appear here. | — |
| Documents | document | No documents yet | Files shared in your chats will appear here. | — |
| Links | link | No links yet | Links shared in your chats will appear here. | — |
| Calls | phone | No calls yet | Calls you make or receive will appear here. | — |
| Sessions | headphones | No sessions yet | Create one to start a real-time space. | Create session |
| Blocked users | user-x | No blocked users | — | — |
| Downloaded modes | download | No modes downloaded | — | — |
| Downloaded voices | volume | No voices downloaded | — | — |

#### 4.11.3 Error states (declarative)

Same layout as empty states, with warning icon + retry button.

**Standard copy:**
- Icon: warning (red)
- Title: varies ("Couldn't load messages", "Couldn't load your chats")
- Action: "Try again"

#### 4.11.4 Loading states

- **Skeleton** for lists (list of gray placeholder rows).
- **Spinner** for inline/button loading (20px, accent color).
- **Progress ring** for file processing.

---

## Section 5 — Component library

This is the complete inventory of primitives and composed components. Designers should design each at all relevant states.

### 5.1 Primitive components (27 total)

#### Form inputs (8)

| Component | States |
|---|---|
| `ui-button` | Default, hover, focus, active, disabled, loading |
| `ui-input` | Default, focus, filled, error, disabled, with icon |
| `ui-textarea` | Same as input + auto-grow |
| `ui-checkbox` | Unchecked, checked, indeterminate, disabled, focus |
| `ui-switch` | Off, on, disabled, focus |
| `ui-radio` | Unchecked, checked, disabled, focus |
| `ui-select` | Default, open, disabled, focus |
| `ui-slider` | Default, dragging, disabled, focus |

#### Display (8)

| Component | States |
|---|---|
| `ui-text` | Variants: size xs-xl, weight normal-bold, color primary/muted/accent/danger, align left/center/right |
| `ui-divider` | Horizontal, vertical |
| `ui-card` | Elevations 0-3, padding none-lg |
| `ui-stack` | Direction row/col, gap, align, justify, wrap |
| `ui-badge` | Variants: success, warning, danger, info, neutral; dot-only |
| `ui-chip` | Default, selected, removable, with icon |
| `ui-timestamp` | Formats: time, date, relative, full |
| `ui-skeleton` | Variants: text, circle, rectangle; multi-line |

#### Interactive overlays (5)

| Component | Purpose |
|---|---|
| `ui-tooltip` | Hover/focus hint |
| `ui-disclosure` | Collapsible section (native details) |
| `ui-sheet` | Bottom sheet (mobile) / modal (desktop) |
| `ui-toast` | Transient notification |
| `ui-context-menu` | Right-click menu |

#### Media and status (6)

| Component | Purpose |
|---|---|
| `ui-profile` | Avatar circle with initial fallback |
| `ui-profile-group` | Composite avatar for groups |
| `ui-image` | Image with aspect ratio, lazy loading |
| `ui-progress` | Progress bar |
| `ui-icon` | Solar icon wrapper |
| `ui-spinner` | Loading spinner |

### 5.2 Composed components

| Component | Layout |
|---|---|
| `chat-bubble` | Message container (see §4.2.3) |
| `chat-bubble-group` | Grouped bubbles |
| `message-text` | Body with markdown |
| `message-attachment` | Attachment in thread |
| `message-reaction` | Reaction chips |
| `message-meta` | Timestamp + status |
| `message-waveform` | Voice waveform |
| `message-audio-player` | Audio player with controls |
| `message-transcript` | Transcript below voice |
| `message-tombstone` | Deleted message placeholder |
| `typing-dots` | Three animated dots |
| `list-row` | Generic row |
| `settings-row` | Settings row with icon-circle |
| `conversation-row` | Room list row |
| `media-thumbnail` | Grid thumbnail with video overlay |
| `link-card` | Link preview card |
| `document-row` | File row |
| `file-icon` | Colored file type icon |
| `nav-item` | Rail or bottom-nav item |
| `form-field` | Label + input + hint/error |
| `search-field` | Search input with clear button |
| `section-header` | Group label |
| `empty-state` | Empty state container |
| `safety-number` | 60-digit display |
| `call-participant` | Call tile |
| `session-card` | Session list entry |
| `session-strip` | Active session bar |
| `session-bar` | In-session controls |
| `session-participant` | Roster entry |

### 5.3 Containers

| Component | Purpose |
|---|---|
| `conversation-list` | Room list |
| `message-thread` | Message scroll area |
| `message-composer` | Composer |
| `media-grid` | Media grid |
| `document-list` | Document list |
| `link-list` | Link list |
| `settings-list` | Settings section list |
| `auth-form` | Auth form container |
| `media-viewer` | Full-screen media viewer |
| `link-detail` | Link detail |
| `document-detail` | Document detail |
| `session-list` | Session list |
| `session-roster` | Participant roster |
| `session-create` | Create session sheet |
| `call-participant-grid` | Call layout |

### 5.4 File type icon mapping

| Category | Color | Extensions |
|---|---|---|
| document | Red `#EF5350` | pdf, doc, docx, odt, rtf, pages |
| spreadsheet | Green `#66BB6A` | xls, xlsx, csv, ods, numbers |
| presentation | Orange `#FFA726` | ppt, pptx, odp, key |
| text | Blue `#42A5F5` | txt, md, json, js, ts, py, rs, go, html, css, log |
| archive | Amber `#FFCA28` | zip, rar, 7z, gz, tar, bz2 |
| design | Purple `#AB47BC` | fig, sketch, xd, psd, ai |
| audio | Teal `#26A69A` | mp3, m4a, wav, ogg, opus, flac, aac |
| generic | Grey `#9E9E9E` | everything else |

Icon size: 32×32 in lists, 48×48 in cards.

### 5.5 Avatar fallback

When no avatar image exists:
- Background: deterministic color from user ID hash (palette: 8 accent colors, all WCAG-safe)
- Initial: first character of display name, uppercase, white text, 16px bold (for 40×40 avatar)

Palette for fallback avatars (all pass WCAG AA on white text):
- `#2FB6AA` (accent-500)
- `#297370` (accent-700)
- `#EC7562` (accent-warm)
- `#7E57C2` (purple)
- `#26A69A` (teal)
- `#EF6C00` (orange)
- `#5C6BC0` (indigo)
- `#8D6E63` (brown)

---

## Section 6 — Interaction patterns

### 6.1 Gestures (mobile)

| Gesture | Surface | Action |
|---|---|---|
| Tap | Buttons, rows | Activate |
| Long-press (500ms) | Message bubble | Context menu |
| Long-press (500ms) | List item | Context menu |
| Swipe-left | Message bubble | (v1.1 deferred — dismiss local messages) |
| Swipe-right (80px) | Message bubble | Reply |
| Swipe-up | Sheet | Dismiss |
| Swipe-down at 1× | Media viewer | Dismiss |
| Pinch | Media viewer | Zoom |
| Swipe horizontal | Media viewer | Previous/next image |
| Swipe down | Pull-to-refresh (list) | Refresh |
| Tap `＋` | Composer | Attachment picker |
| Press-and-hold mic | Composer | Record voice |

### 6.2 Hover (desktop only)

| Surface | Hover state |
|---|---|
| Message bubble | Show hover bar |
| List row | Background darkens to surface-1 |
| Rail icon | Show label, accent left border on active |
| Button | Background darkens |
| Link | Underline + accent color |
| Media thumbnail | Slight zoom + show play icon (video) |
| Attachment preview | Show remove X + hover shadows |

### 6.3 Keyboard (desktop and tablet)

| Shortcut | Action |
|---|---|
| `Cmd/Ctrl+K` | Open slash palette |
| `Cmd/Ctrl+F` | In-thread search `[DEFERRED]` |
| `Cmd/Ctrl+Shift+R` | Toggle read-aloud mode |
| `Escape` | Close modal/menu/palette |
| `↑` / `↓` | Navigate list |
| `Enter` | Select / send (desktop, text input) |
| `Shift+Enter` | New line (desktop text input) |
| `Tab` | Move focus forward |
| `Shift+Tab` | Move focus back |
| `Alt+↑` / `Alt+↓` | Reorder in reorder mode |
| `←` / `→` | Previous/next in media viewer |
| `Backspace` | Delete char / drill out of submenu |

**Focus management rules:**
- Focus is trapped in modals (Tab cycles within, first-focused element is the primary action or the first input).
- Focus returns to the triggering element on close.
- Focus rings visible on keyboard nav, hidden on mouse/touch.

### 6.4 Platform-specific behaviors

| Behavior | Desktop | Tablet | Mobile |
|---|---|---|---|
| Back button | Browser back / `Alt+←` | Android back / iOS edge-swipe | Android hardware back / iOS edge-swipe |
| Modal dismissal | Escape / click outside / X | Same | Swipe-down / back gesture |
| Long-press | Right-click | Long-press | Long-press |
| Input keyboard | Physical | Virtual (optional physical) | Virtual |
| Safe areas | None | Respect iPad safe areas | Respect notch/home bar |
| Composer height | Fixed min 56px | Fixed min 56px | Auto-grow 56-96px above keyboard |

---

## Section 7 — Accessibility requirements

Every design must meet **WCAG 2.1 AA**. Specific requirements:

### 7.1 Color contrast

- **Text on backgrounds:** minimum 4.5:1 for normal text, 3:1 for large text (18px+ or 14px+ bold).
- **UI elements:** minimum 3:1 for icons, borders, focus indicators.
- **Accent color on light backgrounds:** use `--accent-700` (`#297370`), not `--accent-500`. Accent-500 alone doesn't meet 4.5:1 on white.
- **Dark mode:** verify contrast against `--surface-1` and `--surface-2`, not just `--surface-0`.

### 7.2 Touch targets

- **Minimum 44×44 CSS pixels** for any interactive element (mobile and tablet).
- **Minimum 32×32** for desktop-only controls (with 8px spacing between).
- **Composer buttons** must be 44×44 minimum even when visually smaller (padding counts).

### 7.3 Focus indicators

- Visible focus ring on all interactive elements (2px, `--accent-500`, offset 2px).
- Never `outline: none` without a replacement.
- Focus ring visible on keyboard navigation only (not on mouse/touch).
- Focus ring contrast: minimum 3:1 against adjacent color.

### 7.4 Screen reader announcements

- **Live regions** for new messages, toasts, and errors.
  - `role="status"` with `aria-live="polite"` for new messages, non-critical toasts.
  - `role="alert"` with `aria-live="assertive"` for errors.
- **Icon-only buttons** have `aria-label`.
- **Form inputs** have `<label>` associated via `for`/`id`.
- **Error messages** linked via `aria-describedby`.
- **Loading states** announced as "Loading" via `aria-busy`.
- **Empty states** announced once when rendered.

### 7.5 Semantic HTML

- Use `<button>` for actions, `<a>` for navigation.
- Use `<form>` for forms (with submit handlers).
- Use `<h1>`–`<h6>` for heading hierarchy (one `h1` per screen).
- Use `<nav>` for navigation (rail, bottom nav).
- Use `<main>` for primary content.
- Use `<dialog>` for modals (or `role="dialog"` with `aria-modal="true"`).

### 7.6 Reduced motion

All motion respects `prefers-reduced-motion: reduce`:
- Transitions become instant (0.01ms).
- Animations are skipped.
- Spinners become static (or a still indicator).
- Scrolling is instant, not smooth.

### 7.7 Zoom and reflow

- Content is usable at 200% zoom (mobile) without horizontal scroll.
- At 320px viewport width, no horizontal scroll on any screen.
- Landscape orientation works on all screens.

### 7.8 Contrast alternatives

- **Color is never the only indicator.** Example: "Read" is text, not just a green dot. Unread badges have both count and color.
- **Focus is visible without hover.** Desktop users with keyboard navigation must see focus.

---

## Section 8 — Iconography

### 8.1 Icon set

Use **Solar** icons exclusively (`@solar-icons/static`). Two states per icon: `outline` (default) and `filled` (selected/active). No other states.

### 8.2 Sizing

| Context | Size |
|---|---|
| Inline in text | 16×16 |
| Buttons (small) | 20×20 |
| Buttons (default) | 24×24 |
| Rail icons | 24×24 |
| Bottom nav | 24×24 |
| Empty state | 48×48 |
| Call participant avatar | 48×48 |
| Large hero icon | 96×96 (e.g., auth screens) |

### 8.3 Icon vocabulary (partial)

Common icons used across the app:

- Navigation: `home`, `chat-round`, `phone`, `settings`, `gallery`, `document`, `link`, `user`, `shield`
- Actions: `add-circle`, `close-circle`, `check-circle`, `reply`, `smile`, `paperclip`, `microphone`, `send`, `trash`, `pencil`, `download`, `share`, `more-horizontal`, `arrow-left`, `chevron-right`
- Status: `clock`, `refresh`, `warning`, `info-circle`, `lock`, `unlock`, `shield-check`, `eye-slash`, `volume`, `volume-mute`
- Media: `play-circle`, `pause-circle`, `skip-previous`, `skip-next`
- Chat: `bell`, `bell-off`, `chat-round`, `users`, `emoji`, `sticker`
- Calls: `phone`, `phone-down`, `video`, `video-slash`, `microphone-slash`

Designers should reference the Solar icon library for exact names; implementation will use the canonical name from the registry.

### 8.4 Icon + label

Rail items and bottom nav items have icon above label. Other buttons with icon only need `aria-label`.

---

## Section 9 — Copy and localization

### 9.1 Tone

- **Direct, not cute.** "Message deleted" not "Poof, gone!"
- **Honest, not preachy.** "End-to-end encrypted" not "MILITARY-GRADE SECURITY!"
- **Encouraging, not cheerleading.** "Saved" not "Awesome work!"
- **Neutral on failure.** "Could not send" not "Oops, something went wrong!"

### 9.2 Capitalization

- **Sentence case** for most UI text (buttons, headers, labels).
- **Title Case** only for proper nouns and modal titles (rare).
- **All caps** only for section headers in lists (e.g., "CORE" in slash palette, "TODAY" in date separators).

### 9.3 Length constraints

- **Button labels:** 1-3 words
- **Row labels:** 1-4 words
- **Titles:** 1-6 words
- **Body descriptions:** 1 sentence
- **Empty state titles:** 2-4 words
- **Empty state body:** 1 sentence

### 9.4 Strings designers must know

These strings appear across multiple screens. Use them exactly:

- `End-to-end encrypted`
- `Only you can see this`
- `This message was deleted.`
- `Today` / `Yesterday`
- `New messages`
- `Jump to latest`
- `Message deleted`
- `Read N`
- `edited`
- `You`
- `Someone`
- `Untitled room`
- `No chats yet`
- `Setting up encryption…`

### 9.5 Localization

The app is English-only in v1. Design for English text. When the framework supports multiple locales (v1.1), German/French/Japanese will be 20-40% longer or shorter. Design with text truncation in mind (ellipsis at 2 lines for previews).

### 9.6 Pluralization

Design for both singular and plural states of counters:
- `1 member` / `2 members` / `10 members`
- `1 new` / `5 new`
- `Read 1` / `Read 3`

Implementation handles pluralization; design shows both variants.

---

## Section 10 — Motion and transitions

### 10.1 Micro-interactions

- **Button press:** scale 0.98 on active, 120ms.
- **Toggle:** knob slides 120ms ease-out.
- **Checkbox:** checkmark draws 100ms.
- **Hover on list row:** background color transitions 120ms.
- **Focus ring:** appears instantly (no fade).

### 10.2 Surface transitions

- **Modal enter:** fade-scale-in (opacity 0→1, scale 0.96→1) 200ms ease-out.
- **Modal exit:** fade-scale-out (reverse) 150ms.
- **Sheet enter (mobile):** slide-up from below 250ms ease-out.
- **Sheet exit:** slide-down 200ms.
- **Dropdown enter:** fade-scale-in 120ms.
- **Tooltip enter:** fade-in 80ms.
- **Toast enter:** slide-up + fade 200ms; auto-dismiss 3-5s.
- **Banner enter:** slide-down + fade 120ms.

### 10.3 Page transitions (mobile)

- **Push (list → detail):** slide-in from right, 250ms.
- **Pop (detail → list):** slide-out to right, 250ms.
- **Modal enter:** slide-up from bottom, 300ms (full-screen modal).
- **Modal exit:** slide-down, 250ms.

### 10.4 View transitions (browser)

Where supported, use the View Transitions API for:
- Thumbnail → media viewer morph.
- Conversation row → chat detail.

Designs should indicate this transition in the media viewer spec.

### 10.5 List animations

- **New item appearing:** fade-in + slide-in slightly 150ms.
- **Item removal:** fade-out + collapse 150ms.
- **Reorder:** transform translate, 200ms ease-out.

### 10.6 Scroll behaviors

- **Scroll to bottom:** smooth scroll 300ms (or instant if reduced motion).
- **Jump to message:** smooth scroll 400ms, then flash highlight 2s.
- **Pagination load:** no visible scroll jump (anchor preserves position).

---

## Section 11 — Prompt guidance for Google Stitch

This section is specific to using Google Stitch as your design tool. Read it as a supplement to the sections above.

### 11.1 What Stitch does well

- **Static screen layouts.** Describe a screen with real content and Stitch generates a full layout.
- **Empty states.** Provide copy + icon concept + button.
- **Component variations.** "Design three variants of a message bubble: text, with image, with reaction."
- **Dark mode.** Stitch can generate both if you describe the palette once.
- **Text-heavy screens.** Settings, forms, auth.

### 11.2 What Stitch struggles with

- **Real data in lists.** Stitch will show a few rows; verify the layout scales.
- **Multi-state components.** Stitch generates one state per prompt; you need to prompt per state.
- **Exact pixel spacing.** Stitch uses its own spacing; you'll need to align in Figma after.
- **Complex interactions.** Swipe gestures, drag-and-drop, hover states are not visual outputs for Stitch. Design these separately in Figma.

### 11.3 Prompt template

Every prompt should include:

```
[SCREEN] {name}

[PLATFORM] {mobile 390×844 | tablet 834×1112 | desktop 1920×1080}

[THEME] {light | dark}

[CONTEXT] {1-2 sentences about what this screen does}

[LAYOUT]
{describe the structure — panels, header, sections, footer}

[ELEMENTS]
{list the specific components and content}

[COPY]
{exact strings for all text}

[STYLE]
- Palette: accent #2FB6AA, warm accent #EC7562, surface #FFFFFF, muted text #666666
- Typography: system sans, base 16px, headings 600 weight
- Radius: bubbles 18px, cards 8px
- Shadows: subtle (0 2px 8px rgba(0,0,0,0.08))

[CONSTRAINTS]
- Touch targets ≥44×44
- Contrast ≥4.5:1
- Safe areas respected
```

### 11.4 Example prompt (message thread, desktop, light)

```
[SCREEN] Message thread — populated

[PLATFORM] Desktop 1920×1080

[THEME] Light

[CONTEXT] The main conversation view within a room. User is reading a conversation and preparing to reply.

[LAYOUT]
Three-panel desktop layout:
- Left: 64px icon rail (vertical), dark-rimmed icons with labels below. Chat icon highlighted.
- Middle: 360px room list panel. 8 room rows, each 72px tall with avatar, name, preview, unread badge.
- Right: main message thread area (remaining width).

Within the thread panel:
- Top: 56px header with room name "Design Team", headphone icon with badge "3", search icon, phone icon, overflow menu (⋯).
- Middle: scrollable message thread. Show 6-7 messages alternating.
- Bottom: composer with + icon, emoji icon, speaker icon, text input "Message...", send button.

[ELEMENTS]
Messages to show:
- "Today" date separator (centered pill)
- Message from Alice (incoming, left, avatar circle "A"): "Hey team, the new mocks are ready"
- Message from you (outgoing, right, accent background): "Awesome, sending feedback soon"
- Below: "Read 2" in muted text
- Message from Alice: "Here's a screenshot" with image thumbnail 200×150
- Message from Bob (incoming): long text wrapped in bubble max 600px
- "New messages" divider (horizontal line with centered pill)

Composer:
- Light background, top border only
- Icons: paperclip, emoji, volume
- Text input placeholder "Message..."
- Send button circle with arrow icon (accent background)

[COPY]
- Room header: "Design Team"
- Date: "Today"
- Message 1: "Hey team, the new mocks are ready"
- Message 2: "Awesome, sending feedback soon"
- Read receipt: "Read 2"
- Message 3: "Here's a screenshot"
- Message 4: "Just pushed the updated flow. Let me know if the empty states look right — I tried three variants."
- Divider: "New messages"
- Input placeholder: "Message..."

[STYLE]
- Palette: accent #2FB6AA (own bubbles), surface-1 #F5F5F5 (incoming bubbles), surface-0 #FFFFFF (background), text #111111, muted #666666
- Message bubble radius: 18px on all corners (single message), 4px on inner group corners
- Bubble max-width: 600px or 75% of container
- Date separator: 12px muted text in a subtle pill
- Composer: min-height 56px, no rounded border (glass bottom)

[CONSTRAINTS]
- Touch targets irrelevant at desktop, but ensure hover states implied
- Contrast ≥4.5:1
- No horizontal scroll at this width
```

### 11.5 Batching screens for Stitch

Group screens by similarity to reduce prompt overhead:

**Batch 1 — Auth (all themes, all platforms)**
- Login (light, mobile)
- Login (dark, mobile)
- Login (light, desktop)
- Register — mode selection
- Register — choose your own
- Register — generate one
- Save generated username
- Recovery codes display
- Recovery view

**Batch 2 — Messenger shell**
- Conversation list (empty, populated, error) × {mobile, desktop} × {light, dark}
- Bottom nav (mobile)
- Rail (desktop)

**Batch 3 — Thread (per state)**
- Thread populated
- Thread empty
- Thread loading
- Message variants: text, image, video, audio, document, multi-attach, reply, reaction, tombstone, edited, failed, sending

**Batch 4 — Composer**
- Composer empty
- Composer with text
- Composer with reply
- Composer with attachment preview
- Composer with slash palette open
- Attachment picker dropdown

**Batch 5 — Room management**
- Create room modal
- Member list
- Invite modal
- Room settings drawer (each section open, one shot per section)
- Nicknames editor
- Transfer flow states
- Delete room modal

**Batch 6 — Curation**
- Media grid (empty, populated)
- Documents list
- Links list
- Media viewer (image, video, actions bar, thumbnail strip)
- Document detail
- Link detail

**Batch 7 — Calls**
- Pre-call preview (voice, video)
- Incoming call (voice, video)
- In-call voice 1:1
- In-call voice group
- In-call video 1:1 (with self PiP)
- In-call video group (grid)
- In-call video group (focus)
- Minimized PiP
- Call history

**Batch 8 — Sessions**
- Session list (empty, populated)
- Session create sheet (with confidentiality disclosure)
- Session strip
- Session bar
- Session full view

**Batch 9 — Settings**
- Settings shell (desktop section list)
- Each of 11 section screens
- Each sub-modal (profile, password, recovery, devices, blocked, wipe, wallpaper, extension permissions)

**Batch 10 — Notifications**
- In-app banner (message, mention, call variants)
- Permission pre-prompt

**Total screens:** approximately 80-100 Stitch prompts (some batches produce multiple screens per prompt).

### 11.6 Post-Stitch workflow

1. **Generate in Stitch.** Use the prompts above.
2. **Export to Figma.** Stitch exports to Figma-compatible formats.
3. **Refine to spec.** Adjust spacing, colors, radii to the exact values in §2.
4. **Design interactive states.** Hover, focus, active, disabled in Figma.
5. **Design responsive.** Generate mobile/tablet/desktop variants; align them.
6. **Hand off.** Deliverable to engineering: Figma files + this document + annotated components.

### 11.7 What to hand back to engineering

- **Figma file** with the full screen inventory.
- **Component library** as Figma components (with variants for states).
- **Design tokens** in the Figma design system (matching §2).
- **Asset exports:**
  - Icons (from Solar library, exported as SVG)
  - Logo variants (primary, monochrome, 1024×1024 app icon source)
  - Illustration assets (empty states can use icons only; illustrations optional)
- **Prototype links** for critical flows:
  - Registration
  - Sending a message
  - Making a call
  - Joining a session

### 11.8 Things to explicitly NOT design (v1)

Do not design these — they're deferred:

- Bot management UI
- Capsule host UI
- Operator console
- Kiko system voice
- Starred items UI
- Admin panel
- Search (in-thread, global, curation filters)
- Screen sharing controls
- Background blur
- Custom stickers
- Sticker combining
- Passkeys
- Per-room theme customization UI
- Custom wallpapers
- QR scanning for device linking
- Time-based wipe triggers

If a screen spec mentions these, treat them as placeholder for context but don't produce a v1 design.

---

## Closing

This document is intentionally exhaustive. It's a lot to absorb. But design quality in v1 depends on getting these details right the first time — because the app ships across six platforms simultaneously, on a fixed timeline, with a small design team.

**Priorities for design work, in order:**

1. **Auth gate** (login, register, save screen). First impression of the app.
2. **Conversation list + message thread**. 90% of time spent here.
3. **Composer**. Everything revolves around it.
4. **Settings shell + account section**. Users need to know they can configure things.
5. **Curation views**. Trust-through-visibility: "my files are here."
6. **Calls**. High-value feature, users notice the polish.
7. **Room management**. Less frequent, but visible.
8. **Sessions**. Least used, polish last.
9. **Notifications, toasts, error states**. Glue.

**Feedback loop:**
- After each batch of Stitch generations, share them internally for review before refining in Figma.
- Flag any spec ambiguity to the implementation team before guessing.
- The plan's amendments document is the authoritative source for any technical details this handover doesn't cover.

**Deadline guidance:** The engineering team can begin implementing against the spec (which is fully specified) in parallel with design. Designs feed into implementation as they land. Aim for:

- **Week 1-2:** Auth + list + thread (Batch 1, 2, 3, 4).
- **Week 3:** Settings + curation (Batch 9, 6).
- **Week 4:** Calls + sessions + notifications (Batch 7, 8, 10).
- **Week 5:** Polish, hand-off, iterate.

Any questions, ambiguities, or edge cases — reach out before guessing. This is a 15-month project compressed into 6 months of parallel work. The design must be confident and complete from day one because there's no time to redesign after implementation starts.

---

**End of handover.**

## Appendix A — Generated screenshot index

Every screenshot below is generated by `pnpm --filter @atoll/design screenshots` from
`packages/design/`, which consumes the same `@atoll/ui` components as the real app.
The filenames use the §4 screen numbers from this document.

**573 screenshots · 72 screens · three viewports (mobile, tablet, desktop).**

### 4.1.1-login

- [4.1.1-login-desktop-error](../../packages/design/screenshots/4.1.1-login-desktop-error.png)
- [4.1.1-login-desktop-idle](../../packages/design/screenshots/4.1.1-login-desktop-idle.png)
- [4.1.1-login-desktop-network-error](../../packages/design/screenshots/4.1.1-login-desktop-network-error.png)
- [4.1.1-login-desktop-rate-limited](../../packages/design/screenshots/4.1.1-login-desktop-rate-limited.png)
- [4.1.1-login-desktop-validating](../../packages/design/screenshots/4.1.1-login-desktop-validating.png)
- [4.1.1-login-mobile-error](../../packages/design/screenshots/4.1.1-login-mobile-error.png)
- [4.1.1-login-mobile-idle](../../packages/design/screenshots/4.1.1-login-mobile-idle.png)
- [4.1.1-login-mobile-network-error](../../packages/design/screenshots/4.1.1-login-mobile-network-error.png)
- [4.1.1-login-mobile-rate-limited](../../packages/design/screenshots/4.1.1-login-mobile-rate-limited.png)
- [4.1.1-login-mobile-validating](../../packages/design/screenshots/4.1.1-login-mobile-validating.png)
- [4.1.1-login-tablet-error](../../packages/design/screenshots/4.1.1-login-tablet-error.png)
- [4.1.1-login-tablet-idle](../../packages/design/screenshots/4.1.1-login-tablet-idle.png)
- [4.1.1-login-tablet-network-error](../../packages/design/screenshots/4.1.1-login-tablet-network-error.png)
- [4.1.1-login-tablet-rate-limited](../../packages/design/screenshots/4.1.1-login-tablet-rate-limited.png)
- [4.1.1-login-tablet-validating](../../packages/design/screenshots/4.1.1-login-tablet-validating.png)

### 4.1.2-register

- [4.1.2-register-desktop-altcha-error](../../packages/design/screenshots/4.1.2-register-desktop-altcha-error.png)
- [4.1.2-register-desktop-altcha-loading](../../packages/design/screenshots/4.1.2-register-desktop-altcha-loading.png)
- [4.1.2-register-desktop-altcha-ready](../../packages/design/screenshots/4.1.2-register-desktop-altcha-ready.png)
- [4.1.2-register-desktop-altcha-solved](../../packages/design/screenshots/4.1.2-register-desktop-altcha-solved.png)
- [4.1.2-register-desktop-choose-own](../../packages/design/screenshots/4.1.2-register-desktop-choose-own.png)
- [4.1.2-register-desktop-generate-one](../../packages/design/screenshots/4.1.2-register-desktop-generate-one.png)
- [4.1.2-register-mobile-altcha-error](../../packages/design/screenshots/4.1.2-register-mobile-altcha-error.png)
- [4.1.2-register-mobile-altcha-loading](../../packages/design/screenshots/4.1.2-register-mobile-altcha-loading.png)
- [4.1.2-register-mobile-altcha-ready](../../packages/design/screenshots/4.1.2-register-mobile-altcha-ready.png)
- [4.1.2-register-mobile-altcha-solved](../../packages/design/screenshots/4.1.2-register-mobile-altcha-solved.png)
- [4.1.2-register-mobile-choose-own](../../packages/design/screenshots/4.1.2-register-mobile-choose-own.png)
- [4.1.2-register-mobile-generate-one](../../packages/design/screenshots/4.1.2-register-mobile-generate-one.png)
- [4.1.2-register-tablet-altcha-error](../../packages/design/screenshots/4.1.2-register-tablet-altcha-error.png)
- [4.1.2-register-tablet-altcha-loading](../../packages/design/screenshots/4.1.2-register-tablet-altcha-loading.png)
- [4.1.2-register-tablet-altcha-ready](../../packages/design/screenshots/4.1.2-register-tablet-altcha-ready.png)
- [4.1.2-register-tablet-altcha-solved](../../packages/design/screenshots/4.1.2-register-tablet-altcha-solved.png)
- [4.1.2-register-tablet-choose-own](../../packages/design/screenshots/4.1.2-register-tablet-choose-own.png)
- [4.1.2-register-tablet-generate-one](../../packages/design/screenshots/4.1.2-register-tablet-generate-one.png)

### 4.1.3-username-save

- [4.1.3-username-save-desktop-confirm-error](../../packages/design/screenshots/4.1.3-username-save-desktop-confirm-error.png)
- [4.1.3-username-save-desktop-confirmed](../../packages/design/screenshots/4.1.3-username-save-desktop-confirmed.png)
- [4.1.3-username-save-desktop-copied](../../packages/design/screenshots/4.1.3-username-save-desktop-copied.png)
- [4.1.3-username-save-desktop-downloaded](../../packages/design/screenshots/4.1.3-username-save-desktop-downloaded.png)
- [4.1.3-username-save-desktop-pending](../../packages/design/screenshots/4.1.3-username-save-desktop-pending.png)
- [4.1.3-username-save-mobile-confirm-error](../../packages/design/screenshots/4.1.3-username-save-mobile-confirm-error.png)
- [4.1.3-username-save-mobile-confirmed](../../packages/design/screenshots/4.1.3-username-save-mobile-confirmed.png)
- [4.1.3-username-save-mobile-copied](../../packages/design/screenshots/4.1.3-username-save-mobile-copied.png)
- [4.1.3-username-save-mobile-downloaded](../../packages/design/screenshots/4.1.3-username-save-mobile-downloaded.png)
- [4.1.3-username-save-mobile-pending](../../packages/design/screenshots/4.1.3-username-save-mobile-pending.png)
- [4.1.3-username-save-tablet-confirm-error](../../packages/design/screenshots/4.1.3-username-save-tablet-confirm-error.png)
- [4.1.3-username-save-tablet-confirmed](../../packages/design/screenshots/4.1.3-username-save-tablet-confirmed.png)
- [4.1.3-username-save-tablet-copied](../../packages/design/screenshots/4.1.3-username-save-tablet-copied.png)
- [4.1.3-username-save-tablet-downloaded](../../packages/design/screenshots/4.1.3-username-save-tablet-downloaded.png)
- [4.1.3-username-save-tablet-pending](../../packages/design/screenshots/4.1.3-username-save-tablet-pending.png)

### 4.1.4-recovery-codes

- [4.1.4-recovery-codes-desktop-confirm-error](../../packages/design/screenshots/4.1.4-recovery-codes-desktop-confirm-error.png)
- [4.1.4-recovery-codes-desktop-confirmed](../../packages/design/screenshots/4.1.4-recovery-codes-desktop-confirmed.png)
- [4.1.4-recovery-codes-desktop-display](../../packages/design/screenshots/4.1.4-recovery-codes-desktop-display.png)
- [4.1.4-recovery-codes-desktop-downloaded](../../packages/design/screenshots/4.1.4-recovery-codes-desktop-downloaded.png)
- [4.1.4-recovery-codes-mobile-confirm-error](../../packages/design/screenshots/4.1.4-recovery-codes-mobile-confirm-error.png)
- [4.1.4-recovery-codes-mobile-confirmed](../../packages/design/screenshots/4.1.4-recovery-codes-mobile-confirmed.png)
- [4.1.4-recovery-codes-mobile-display](../../packages/design/screenshots/4.1.4-recovery-codes-mobile-display.png)
- [4.1.4-recovery-codes-mobile-downloaded](../../packages/design/screenshots/4.1.4-recovery-codes-mobile-downloaded.png)
- [4.1.4-recovery-codes-tablet-confirm-error](../../packages/design/screenshots/4.1.4-recovery-codes-tablet-confirm-error.png)
- [4.1.4-recovery-codes-tablet-confirmed](../../packages/design/screenshots/4.1.4-recovery-codes-tablet-confirmed.png)
- [4.1.4-recovery-codes-tablet-display](../../packages/design/screenshots/4.1.4-recovery-codes-tablet-display.png)
- [4.1.4-recovery-codes-tablet-downloaded](../../packages/design/screenshots/4.1.4-recovery-codes-tablet-downloaded.png)

### 4.1.5-recovery

- [4.1.5-recovery-desktop-error](../../packages/design/screenshots/4.1.5-recovery-desktop-error.png)
- [4.1.5-recovery-desktop-idle](../../packages/design/screenshots/4.1.5-recovery-desktop-idle.png)
- [4.1.5-recovery-desktop-password-mismatch](../../packages/design/screenshots/4.1.5-recovery-desktop-password-mismatch.png)
- [4.1.5-recovery-desktop-rate-limited](../../packages/design/screenshots/4.1.5-recovery-desktop-rate-limited.png)
- [4.1.5-recovery-mobile-error](../../packages/design/screenshots/4.1.5-recovery-mobile-error.png)
- [4.1.5-recovery-mobile-idle](../../packages/design/screenshots/4.1.5-recovery-mobile-idle.png)
- [4.1.5-recovery-mobile-password-mismatch](../../packages/design/screenshots/4.1.5-recovery-mobile-password-mismatch.png)
- [4.1.5-recovery-mobile-rate-limited](../../packages/design/screenshots/4.1.5-recovery-mobile-rate-limited.png)
- [4.1.5-recovery-tablet-error](../../packages/design/screenshots/4.1.5-recovery-tablet-error.png)
- [4.1.5-recovery-tablet-idle](../../packages/design/screenshots/4.1.5-recovery-tablet-idle.png)
- [4.1.5-recovery-tablet-password-mismatch](../../packages/design/screenshots/4.1.5-recovery-tablet-password-mismatch.png)
- [4.1.5-recovery-tablet-rate-limited](../../packages/design/screenshots/4.1.5-recovery-tablet-rate-limited.png)

### 4.1.6-account

- [4.1.6-account-desktop-deleted](../../packages/design/screenshots/4.1.6-account-desktop-deleted.png)
- [4.1.6-account-desktop-disabled](../../packages/design/screenshots/4.1.6-account-desktop-disabled.png)
- [4.1.6-account-mobile-deleted](../../packages/design/screenshots/4.1.6-account-mobile-deleted.png)
- [4.1.6-account-mobile-disabled](../../packages/design/screenshots/4.1.6-account-mobile-disabled.png)
- [4.1.6-account-tablet-deleted](../../packages/design/screenshots/4.1.6-account-tablet-deleted.png)
- [4.1.6-account-tablet-disabled](../../packages/design/screenshots/4.1.6-account-tablet-disabled.png)

### 4.10.1-in-app-banner

- [4.10.1-in-app-banner-desktop-call](../../packages/design/screenshots/4.10.1-in-app-banner-desktop-call.png)
- [4.10.1-in-app-banner-desktop-member-change](../../packages/design/screenshots/4.10.1-in-app-banner-desktop-member-change.png)
- [4.10.1-in-app-banner-desktop-mention](../../packages/design/screenshots/4.10.1-in-app-banner-desktop-mention.png)
- [4.10.1-in-app-banner-desktop-message](../../packages/design/screenshots/4.10.1-in-app-banner-desktop-message.png)
- [4.10.1-in-app-banner-mobile-call](../../packages/design/screenshots/4.10.1-in-app-banner-mobile-call.png)
- [4.10.1-in-app-banner-mobile-member-change](../../packages/design/screenshots/4.10.1-in-app-banner-mobile-member-change.png)
- [4.10.1-in-app-banner-mobile-mention](../../packages/design/screenshots/4.10.1-in-app-banner-mobile-mention.png)
- [4.10.1-in-app-banner-mobile-message](../../packages/design/screenshots/4.10.1-in-app-banner-mobile-message.png)
- [4.10.1-in-app-banner-tablet-call](../../packages/design/screenshots/4.10.1-in-app-banner-tablet-call.png)
- [4.10.1-in-app-banner-tablet-member-change](../../packages/design/screenshots/4.10.1-in-app-banner-tablet-member-change.png)
- [4.10.1-in-app-banner-tablet-mention](../../packages/design/screenshots/4.10.1-in-app-banner-tablet-mention.png)
- [4.10.1-in-app-banner-tablet-message](../../packages/design/screenshots/4.10.1-in-app-banner-tablet-message.png)

### 4.11.1-toast

- [4.11.1-toast-desktop-error](../../packages/design/screenshots/4.11.1-toast-desktop-error.png)
- [4.11.1-toast-desktop-info](../../packages/design/screenshots/4.11.1-toast-desktop-info.png)
- [4.11.1-toast-desktop-success](../../packages/design/screenshots/4.11.1-toast-desktop-success.png)
- [4.11.1-toast-mobile-error](../../packages/design/screenshots/4.11.1-toast-mobile-error.png)
- [4.11.1-toast-mobile-info](../../packages/design/screenshots/4.11.1-toast-mobile-info.png)
- [4.11.1-toast-mobile-success](../../packages/design/screenshots/4.11.1-toast-mobile-success.png)
- [4.11.1-toast-tablet-error](../../packages/design/screenshots/4.11.1-toast-tablet-error.png)
- [4.11.1-toast-tablet-info](../../packages/design/screenshots/4.11.1-toast-tablet-info.png)
- [4.11.1-toast-tablet-success](../../packages/design/screenshots/4.11.1-toast-tablet-success.png)

### 4.11.2-empty-state

- [4.11.2-empty-state-desktop-blocked-users](../../packages/design/screenshots/4.11.2-empty-state-desktop-blocked-users.png)
- [4.11.2-empty-state-desktop-modes](../../packages/design/screenshots/4.11.2-empty-state-desktop-modes.png)
- [4.11.2-empty-state-desktop-voices](../../packages/design/screenshots/4.11.2-empty-state-desktop-voices.png)
- [4.11.2-empty-state-mobile-blocked-users](../../packages/design/screenshots/4.11.2-empty-state-mobile-blocked-users.png)
- [4.11.2-empty-state-mobile-modes](../../packages/design/screenshots/4.11.2-empty-state-mobile-modes.png)
- [4.11.2-empty-state-mobile-voices](../../packages/design/screenshots/4.11.2-empty-state-mobile-voices.png)
- [4.11.2-empty-state-tablet-blocked-users](../../packages/design/screenshots/4.11.2-empty-state-tablet-blocked-users.png)
- [4.11.2-empty-state-tablet-modes](../../packages/design/screenshots/4.11.2-empty-state-tablet-modes.png)
- [4.11.2-empty-state-tablet-voices](../../packages/design/screenshots/4.11.2-empty-state-tablet-voices.png)

### 4.11.3-error-state

- [4.11.3-error-state-desktop-default](../../packages/design/screenshots/4.11.3-error-state-desktop-default.png)
- [4.11.3-error-state-mobile-default](../../packages/design/screenshots/4.11.3-error-state-mobile-default.png)
- [4.11.3-error-state-tablet-default](../../packages/design/screenshots/4.11.3-error-state-tablet-default.png)

### 4.11.4-progress-ring

- [4.11.4-progress-ring-desktop-default](../../packages/design/screenshots/4.11.4-progress-ring-desktop-default.png)
- [4.11.4-progress-ring-mobile-default](../../packages/design/screenshots/4.11.4-progress-ring-mobile-default.png)
- [4.11.4-progress-ring-tablet-default](../../packages/design/screenshots/4.11.4-progress-ring-tablet-default.png)

### 4.11.4-skeleton

- [4.11.4-skeleton-desktop-default](../../packages/design/screenshots/4.11.4-skeleton-desktop-default.png)
- [4.11.4-skeleton-mobile-default](../../packages/design/screenshots/4.11.4-skeleton-mobile-default.png)
- [4.11.4-skeleton-tablet-default](../../packages/design/screenshots/4.11.4-skeleton-tablet-default.png)

### 4.11.4-spinner

- [4.11.4-spinner-desktop-default](../../packages/design/screenshots/4.11.4-spinner-desktop-default.png)
- [4.11.4-spinner-mobile-default](../../packages/design/screenshots/4.11.4-spinner-mobile-default.png)
- [4.11.4-spinner-tablet-default](../../packages/design/screenshots/4.11.4-spinner-tablet-default.png)

### 4.2.1-shell

- [4.2.1-shell-desktop-desktop](../../packages/design/screenshots/4.2.1-shell-desktop-desktop.png)
- [4.2.1-shell-desktop-mobile-detail](../../packages/design/screenshots/4.2.1-shell-desktop-mobile-detail.png)
- [4.2.1-shell-desktop-mobile-list](../../packages/design/screenshots/4.2.1-shell-desktop-mobile-list.png)
- [4.2.1-shell-desktop-tablet](../../packages/design/screenshots/4.2.1-shell-desktop-tablet.png)
- [4.2.1-shell-mobile-desktop](../../packages/design/screenshots/4.2.1-shell-mobile-desktop.png)
- [4.2.1-shell-mobile-mobile-detail](../../packages/design/screenshots/4.2.1-shell-mobile-mobile-detail.png)
- [4.2.1-shell-mobile-mobile-list](../../packages/design/screenshots/4.2.1-shell-mobile-mobile-list.png)
- [4.2.1-shell-mobile-tablet](../../packages/design/screenshots/4.2.1-shell-mobile-tablet.png)
- [4.2.1-shell-tablet-desktop](../../packages/design/screenshots/4.2.1-shell-tablet-desktop.png)
- [4.2.1-shell-tablet-mobile-detail](../../packages/design/screenshots/4.2.1-shell-tablet-mobile-detail.png)
- [4.2.1-shell-tablet-mobile-list](../../packages/design/screenshots/4.2.1-shell-tablet-mobile-list.png)
- [4.2.1-shell-tablet-tablet](../../packages/design/screenshots/4.2.1-shell-tablet-tablet.png)

### 4.2.2-conversation-list

- [4.2.2-conversation-list-desktop-active](../../packages/design/screenshots/4.2.2-conversation-list-desktop-active.png)
- [4.2.2-conversation-list-desktop-default](../../packages/design/screenshots/4.2.2-conversation-list-desktop-default.png)
- [4.2.2-conversation-list-desktop-draft](../../packages/design/screenshots/4.2.2-conversation-list-desktop-draft.png)
- [4.2.2-conversation-list-desktop-empty](../../packages/design/screenshots/4.2.2-conversation-list-desktop-empty.png)
- [4.2.2-conversation-list-desktop-error](../../packages/design/screenshots/4.2.2-conversation-list-desktop-error.png)
- [4.2.2-conversation-list-desktop-mention](../../packages/design/screenshots/4.2.2-conversation-list-desktop-mention.png)
- [4.2.2-conversation-list-desktop-mobile](../../packages/design/screenshots/4.2.2-conversation-list-desktop-mobile.png)
- [4.2.2-conversation-list-desktop-muted](../../packages/design/screenshots/4.2.2-conversation-list-desktop-muted.png)
- [4.2.2-conversation-list-desktop-typing](../../packages/design/screenshots/4.2.2-conversation-list-desktop-typing.png)
- [4.2.2-conversation-list-desktop-unread](../../packages/design/screenshots/4.2.2-conversation-list-desktop-unread.png)
- [4.2.2-conversation-list-mobile-active](../../packages/design/screenshots/4.2.2-conversation-list-mobile-active.png)
- [4.2.2-conversation-list-mobile-default](../../packages/design/screenshots/4.2.2-conversation-list-mobile-default.png)
- [4.2.2-conversation-list-mobile-draft](../../packages/design/screenshots/4.2.2-conversation-list-mobile-draft.png)
- [4.2.2-conversation-list-mobile-empty](../../packages/design/screenshots/4.2.2-conversation-list-mobile-empty.png)
- [4.2.2-conversation-list-mobile-error](../../packages/design/screenshots/4.2.2-conversation-list-mobile-error.png)
- [4.2.2-conversation-list-mobile-mention](../../packages/design/screenshots/4.2.2-conversation-list-mobile-mention.png)
- [4.2.2-conversation-list-mobile-mobile](../../packages/design/screenshots/4.2.2-conversation-list-mobile-mobile.png)
- [4.2.2-conversation-list-mobile-muted](../../packages/design/screenshots/4.2.2-conversation-list-mobile-muted.png)
- [4.2.2-conversation-list-mobile-typing](../../packages/design/screenshots/4.2.2-conversation-list-mobile-typing.png)
- [4.2.2-conversation-list-mobile-unread](../../packages/design/screenshots/4.2.2-conversation-list-mobile-unread.png)
- [4.2.2-conversation-list-tablet-active](../../packages/design/screenshots/4.2.2-conversation-list-tablet-active.png)
- [4.2.2-conversation-list-tablet-default](../../packages/design/screenshots/4.2.2-conversation-list-tablet-default.png)
- [4.2.2-conversation-list-tablet-draft](../../packages/design/screenshots/4.2.2-conversation-list-tablet-draft.png)
- [4.2.2-conversation-list-tablet-empty](../../packages/design/screenshots/4.2.2-conversation-list-tablet-empty.png)
- [4.2.2-conversation-list-tablet-error](../../packages/design/screenshots/4.2.2-conversation-list-tablet-error.png)
- [4.2.2-conversation-list-tablet-mention](../../packages/design/screenshots/4.2.2-conversation-list-tablet-mention.png)
- [4.2.2-conversation-list-tablet-mobile](../../packages/design/screenshots/4.2.2-conversation-list-tablet-mobile.png)
- [4.2.2-conversation-list-tablet-muted](../../packages/design/screenshots/4.2.2-conversation-list-tablet-muted.png)
- [4.2.2-conversation-list-tablet-typing](../../packages/design/screenshots/4.2.2-conversation-list-tablet-typing.png)
- [4.2.2-conversation-list-tablet-unread](../../packages/design/screenshots/4.2.2-conversation-list-tablet-unread.png)

### 4.2.3-message-thread

- [4.2.3-message-thread-desktop-edited](../../packages/design/screenshots/4.2.3-message-thread-desktop-edited.png)
- [4.2.3-message-thread-desktop-empty](../../packages/design/screenshots/4.2.3-message-thread-desktop-empty.png)
- [4.2.3-message-thread-desktop-error](../../packages/design/screenshots/4.2.3-message-thread-desktop-error.png)
- [4.2.3-message-thread-desktop-failed](../../packages/design/screenshots/4.2.3-message-thread-desktop-failed.png)
- [4.2.3-message-thread-desktop-loading](../../packages/design/screenshots/4.2.3-message-thread-desktop-loading.png)
- [4.2.3-message-thread-desktop-local](../../packages/design/screenshots/4.2.3-message-thread-desktop-local.png)
- [4.2.3-message-thread-desktop-mls-pending](../../packages/design/screenshots/4.2.3-message-thread-desktop-mls-pending.png)
- [4.2.3-message-thread-desktop-new-messages-divider](../../packages/design/screenshots/4.2.3-message-thread-desktop-new-messages-divider.png)
- [4.2.3-message-thread-desktop-populated](../../packages/design/screenshots/4.2.3-message-thread-desktop-populated.png)
- [4.2.3-message-thread-desktop-read](../../packages/design/screenshots/4.2.3-message-thread-desktop-read.png)
- [4.2.3-message-thread-desktop-scroll-to-bottom-fab](../../packages/design/screenshots/4.2.3-message-thread-desktop-scroll-to-bottom-fab.png)
- [4.2.3-message-thread-desktop-sending](../../packages/design/screenshots/4.2.3-message-thread-desktop-sending.png)
- [4.2.3-message-thread-desktop-tombstone](../../packages/design/screenshots/4.2.3-message-thread-desktop-tombstone.png)
- [4.2.3-message-thread-mobile-edited](../../packages/design/screenshots/4.2.3-message-thread-mobile-edited.png)
- [4.2.3-message-thread-mobile-empty](../../packages/design/screenshots/4.2.3-message-thread-mobile-empty.png)
- [4.2.3-message-thread-mobile-error](../../packages/design/screenshots/4.2.3-message-thread-mobile-error.png)
- [4.2.3-message-thread-mobile-failed](../../packages/design/screenshots/4.2.3-message-thread-mobile-failed.png)
- [4.2.3-message-thread-mobile-loading](../../packages/design/screenshots/4.2.3-message-thread-mobile-loading.png)
- [4.2.3-message-thread-mobile-local](../../packages/design/screenshots/4.2.3-message-thread-mobile-local.png)
- [4.2.3-message-thread-mobile-mls-pending](../../packages/design/screenshots/4.2.3-message-thread-mobile-mls-pending.png)
- [4.2.3-message-thread-mobile-new-messages-divider](../../packages/design/screenshots/4.2.3-message-thread-mobile-new-messages-divider.png)
- [4.2.3-message-thread-mobile-populated](../../packages/design/screenshots/4.2.3-message-thread-mobile-populated.png)
- [4.2.3-message-thread-mobile-read](../../packages/design/screenshots/4.2.3-message-thread-mobile-read.png)
- [4.2.3-message-thread-mobile-scroll-to-bottom-fab](../../packages/design/screenshots/4.2.3-message-thread-mobile-scroll-to-bottom-fab.png)
- [4.2.3-message-thread-mobile-sending](../../packages/design/screenshots/4.2.3-message-thread-mobile-sending.png)
- [4.2.3-message-thread-mobile-tombstone](../../packages/design/screenshots/4.2.3-message-thread-mobile-tombstone.png)
- [4.2.3-message-thread-tablet-edited](../../packages/design/screenshots/4.2.3-message-thread-tablet-edited.png)
- [4.2.3-message-thread-tablet-empty](../../packages/design/screenshots/4.2.3-message-thread-tablet-empty.png)
- [4.2.3-message-thread-tablet-error](../../packages/design/screenshots/4.2.3-message-thread-tablet-error.png)
- [4.2.3-message-thread-tablet-failed](../../packages/design/screenshots/4.2.3-message-thread-tablet-failed.png)
- [4.2.3-message-thread-tablet-loading](../../packages/design/screenshots/4.2.3-message-thread-tablet-loading.png)
- [4.2.3-message-thread-tablet-local](../../packages/design/screenshots/4.2.3-message-thread-tablet-local.png)
- [4.2.3-message-thread-tablet-mls-pending](../../packages/design/screenshots/4.2.3-message-thread-tablet-mls-pending.png)
- [4.2.3-message-thread-tablet-new-messages-divider](../../packages/design/screenshots/4.2.3-message-thread-tablet-new-messages-divider.png)
- [4.2.3-message-thread-tablet-populated](../../packages/design/screenshots/4.2.3-message-thread-tablet-populated.png)
- [4.2.3-message-thread-tablet-read](../../packages/design/screenshots/4.2.3-message-thread-tablet-read.png)
- [4.2.3-message-thread-tablet-scroll-to-bottom-fab](../../packages/design/screenshots/4.2.3-message-thread-tablet-scroll-to-bottom-fab.png)
- [4.2.3-message-thread-tablet-sending](../../packages/design/screenshots/4.2.3-message-thread-tablet-sending.png)
- [4.2.3-message-thread-tablet-tombstone](../../packages/design/screenshots/4.2.3-message-thread-tablet-tombstone.png)

### 4.2.4-composer

- [4.2.4-composer-desktop-attachment-preview](../../packages/design/screenshots/4.2.4-composer-desktop-attachment-preview.png)
- [4.2.4-composer-desktop-editing](../../packages/design/screenshots/4.2.4-composer-desktop-editing.png)
- [4.2.4-composer-desktop-empty](../../packages/design/screenshots/4.2.4-composer-desktop-empty.png)
- [4.2.4-composer-desktop-has-text](../../packages/design/screenshots/4.2.4-composer-desktop-has-text.png)
- [4.2.4-composer-desktop-reply-preview](../../packages/design/screenshots/4.2.4-composer-desktop-reply-preview.png)
- [4.2.4-composer-desktop-sending](../../packages/design/screenshots/4.2.4-composer-desktop-sending.png)
- [4.2.4-composer-desktop-slash-open](../../packages/design/screenshots/4.2.4-composer-desktop-slash-open.png)
- [4.2.4-composer-mobile-attachment-preview](../../packages/design/screenshots/4.2.4-composer-mobile-attachment-preview.png)
- [4.2.4-composer-mobile-editing](../../packages/design/screenshots/4.2.4-composer-mobile-editing.png)
- [4.2.4-composer-mobile-empty](../../packages/design/screenshots/4.2.4-composer-mobile-empty.png)
- [4.2.4-composer-mobile-has-text](../../packages/design/screenshots/4.2.4-composer-mobile-has-text.png)
- [4.2.4-composer-mobile-reply-preview](../../packages/design/screenshots/4.2.4-composer-mobile-reply-preview.png)
- [4.2.4-composer-mobile-sending](../../packages/design/screenshots/4.2.4-composer-mobile-sending.png)
- [4.2.4-composer-mobile-slash-open](../../packages/design/screenshots/4.2.4-composer-mobile-slash-open.png)
- [4.2.4-composer-tablet-attachment-preview](../../packages/design/screenshots/4.2.4-composer-tablet-attachment-preview.png)
- [4.2.4-composer-tablet-editing](../../packages/design/screenshots/4.2.4-composer-tablet-editing.png)
- [4.2.4-composer-tablet-empty](../../packages/design/screenshots/4.2.4-composer-tablet-empty.png)
- [4.2.4-composer-tablet-has-text](../../packages/design/screenshots/4.2.4-composer-tablet-has-text.png)
- [4.2.4-composer-tablet-reply-preview](../../packages/design/screenshots/4.2.4-composer-tablet-reply-preview.png)
- [4.2.4-composer-tablet-sending](../../packages/design/screenshots/4.2.4-composer-tablet-sending.png)
- [4.2.4-composer-tablet-slash-open](../../packages/design/screenshots/4.2.4-composer-tablet-slash-open.png)

### 4.3.1-attachment-picker

- [4.3.1-attachment-picker-desktop-desktop](../../packages/design/screenshots/4.3.1-attachment-picker-desktop-desktop.png)
- [4.3.1-attachment-picker-desktop-mobile](../../packages/design/screenshots/4.3.1-attachment-picker-desktop-mobile.png)
- [4.3.1-attachment-picker-mobile-desktop](../../packages/design/screenshots/4.3.1-attachment-picker-mobile-desktop.png)
- [4.3.1-attachment-picker-mobile-mobile](../../packages/design/screenshots/4.3.1-attachment-picker-mobile-mobile.png)
- [4.3.1-attachment-picker-tablet-desktop](../../packages/design/screenshots/4.3.1-attachment-picker-tablet-desktop.png)
- [4.3.1-attachment-picker-tablet-mobile](../../packages/design/screenshots/4.3.1-attachment-picker-tablet-mobile.png)

### 4.3.2-slash-palette

- [4.3.2-slash-palette-desktop-filtering](../../packages/design/screenshots/4.3.2-slash-palette-desktop-filtering.png)
- [4.3.2-slash-palette-desktop-no-matches](../../packages/design/screenshots/4.3.2-slash-palette-desktop-no-matches.png)
- [4.3.2-slash-palette-desktop-open-unfiltered](../../packages/design/screenshots/4.3.2-slash-palette-desktop-open-unfiltered.png)
- [4.3.2-slash-palette-desktop-subcommand](../../packages/design/screenshots/4.3.2-slash-palette-desktop-subcommand.png)
- [4.3.2-slash-palette-mobile-filtering](../../packages/design/screenshots/4.3.2-slash-palette-mobile-filtering.png)
- [4.3.2-slash-palette-mobile-no-matches](../../packages/design/screenshots/4.3.2-slash-palette-mobile-no-matches.png)
- [4.3.2-slash-palette-mobile-open-unfiltered](../../packages/design/screenshots/4.3.2-slash-palette-mobile-open-unfiltered.png)
- [4.3.2-slash-palette-mobile-subcommand](../../packages/design/screenshots/4.3.2-slash-palette-mobile-subcommand.png)
- [4.3.2-slash-palette-tablet-filtering](../../packages/design/screenshots/4.3.2-slash-palette-tablet-filtering.png)
- [4.3.2-slash-palette-tablet-no-matches](../../packages/design/screenshots/4.3.2-slash-palette-tablet-no-matches.png)
- [4.3.2-slash-palette-tablet-open-unfiltered](../../packages/design/screenshots/4.3.2-slash-palette-tablet-open-unfiltered.png)
- [4.3.2-slash-palette-tablet-subcommand](../../packages/design/screenshots/4.3.2-slash-palette-tablet-subcommand.png)

### 4.3.3-attachment-preview

- [4.3.3-attachment-preview-desktop-failed](../../packages/design/screenshots/4.3.3-attachment-preview-desktop-failed.png)
- [4.3.3-attachment-preview-desktop-pending](../../packages/design/screenshots/4.3.3-attachment-preview-desktop-pending.png)
- [4.3.3-attachment-preview-desktop-ready](../../packages/design/screenshots/4.3.3-attachment-preview-desktop-ready.png)
- [4.3.3-attachment-preview-desktop-send-disabled](../../packages/design/screenshots/4.3.3-attachment-preview-desktop-send-disabled.png)
- [4.3.3-attachment-preview-desktop-transcoding](../../packages/design/screenshots/4.3.3-attachment-preview-desktop-transcoding.png)
- [4.3.3-attachment-preview-desktop-uploading](../../packages/design/screenshots/4.3.3-attachment-preview-desktop-uploading.png)
- [4.3.3-attachment-preview-mobile-failed](../../packages/design/screenshots/4.3.3-attachment-preview-mobile-failed.png)
- [4.3.3-attachment-preview-mobile-pending](../../packages/design/screenshots/4.3.3-attachment-preview-mobile-pending.png)
- [4.3.3-attachment-preview-mobile-ready](../../packages/design/screenshots/4.3.3-attachment-preview-mobile-ready.png)
- [4.3.3-attachment-preview-mobile-send-disabled](../../packages/design/screenshots/4.3.3-attachment-preview-mobile-send-disabled.png)
- [4.3.3-attachment-preview-mobile-transcoding](../../packages/design/screenshots/4.3.3-attachment-preview-mobile-transcoding.png)
- [4.3.3-attachment-preview-mobile-uploading](../../packages/design/screenshots/4.3.3-attachment-preview-mobile-uploading.png)
- [4.3.3-attachment-preview-tablet-failed](../../packages/design/screenshots/4.3.3-attachment-preview-tablet-failed.png)
- [4.3.3-attachment-preview-tablet-pending](../../packages/design/screenshots/4.3.3-attachment-preview-tablet-pending.png)
- [4.3.3-attachment-preview-tablet-ready](../../packages/design/screenshots/4.3.3-attachment-preview-tablet-ready.png)
- [4.3.3-attachment-preview-tablet-send-disabled](../../packages/design/screenshots/4.3.3-attachment-preview-tablet-send-disabled.png)
- [4.3.3-attachment-preview-tablet-transcoding](../../packages/design/screenshots/4.3.3-attachment-preview-tablet-transcoding.png)
- [4.3.3-attachment-preview-tablet-uploading](../../packages/design/screenshots/4.3.3-attachment-preview-tablet-uploading.png)

### 4.3.4-p2p-member-picker

- [4.3.4-p2p-member-picker-desktop-idle](../../packages/design/screenshots/4.3.4-p2p-member-picker-desktop-idle.png)
- [4.3.4-p2p-member-picker-desktop-offline-members](../../packages/design/screenshots/4.3.4-p2p-member-picker-desktop-offline-members.png)
- [4.3.4-p2p-member-picker-mobile-idle](../../packages/design/screenshots/4.3.4-p2p-member-picker-mobile-idle.png)
- [4.3.4-p2p-member-picker-mobile-offline-members](../../packages/design/screenshots/4.3.4-p2p-member-picker-mobile-offline-members.png)
- [4.3.4-p2p-member-picker-tablet-idle](../../packages/design/screenshots/4.3.4-p2p-member-picker-tablet-idle.png)
- [4.3.4-p2p-member-picker-tablet-offline-members](../../packages/design/screenshots/4.3.4-p2p-member-picker-tablet-offline-members.png)

### 4.4.1-context-menu

- [4.4.1-context-menu-desktop-default](../../packages/design/screenshots/4.4.1-context-menu-desktop-default.png)
- [4.4.1-context-menu-desktop-own-message](../../packages/design/screenshots/4.4.1-context-menu-desktop-own-message.png)
- [4.4.1-context-menu-desktop-owner-moderation](../../packages/design/screenshots/4.4.1-context-menu-desktop-owner-moderation.png)
- [4.4.1-context-menu-mobile-default](../../packages/design/screenshots/4.4.1-context-menu-mobile-default.png)
- [4.4.1-context-menu-mobile-own-message](../../packages/design/screenshots/4.4.1-context-menu-mobile-own-message.png)
- [4.4.1-context-menu-mobile-owner-moderation](../../packages/design/screenshots/4.4.1-context-menu-mobile-owner-moderation.png)
- [4.4.1-context-menu-tablet-default](../../packages/design/screenshots/4.4.1-context-menu-tablet-default.png)
- [4.4.1-context-menu-tablet-own-message](../../packages/design/screenshots/4.4.1-context-menu-tablet-own-message.png)
- [4.4.1-context-menu-tablet-owner-moderation](../../packages/design/screenshots/4.4.1-context-menu-tablet-owner-moderation.png)

### 4.4.2-hover-bar

- [4.4.2-hover-bar-desktop-idle](../../packages/design/screenshots/4.4.2-hover-bar-desktop-idle.png)
- [4.4.2-hover-bar-mobile-idle](../../packages/design/screenshots/4.4.2-hover-bar-mobile-idle.png)
- [4.4.2-hover-bar-tablet-idle](../../packages/design/screenshots/4.4.2-hover-bar-tablet-idle.png)

### 4.4.3-edit-history

- [4.4.3-edit-history-desktop-desktop](../../packages/design/screenshots/4.4.3-edit-history-desktop-desktop.png)
- [4.4.3-edit-history-desktop-mobile](../../packages/design/screenshots/4.4.3-edit-history-desktop-mobile.png)
- [4.4.3-edit-history-mobile-desktop](../../packages/design/screenshots/4.4.3-edit-history-mobile-desktop.png)
- [4.4.3-edit-history-mobile-mobile](../../packages/design/screenshots/4.4.3-edit-history-mobile-mobile.png)
- [4.4.3-edit-history-tablet-desktop](../../packages/design/screenshots/4.4.3-edit-history-tablet-desktop.png)
- [4.4.3-edit-history-tablet-mobile](../../packages/design/screenshots/4.4.3-edit-history-tablet-mobile.png)

### 4.4.4-reactions-picker

- [4.4.4-reactions-picker-desktop-idle](../../packages/design/screenshots/4.4.4-reactions-picker-desktop-idle.png)
- [4.4.4-reactions-picker-mobile-idle](../../packages/design/screenshots/4.4.4-reactions-picker-mobile-idle.png)
- [4.4.4-reactions-picker-tablet-idle](../../packages/design/screenshots/4.4.4-reactions-picker-tablet-idle.png)

### 4.5.1-create-room

- [4.5.1-create-room-desktop-step1-members](../../packages/design/screenshots/4.5.1-create-room-desktop-step1-members.png)
- [4.5.1-create-room-desktop-step2-customize](../../packages/design/screenshots/4.5.1-create-room-desktop-step2-customize.png)
- [4.5.1-create-room-mobile-step1-members](../../packages/design/screenshots/4.5.1-create-room-mobile-step1-members.png)
- [4.5.1-create-room-mobile-step2-customize](../../packages/design/screenshots/4.5.1-create-room-mobile-step2-customize.png)
- [4.5.1-create-room-tablet-step1-members](../../packages/design/screenshots/4.5.1-create-room-tablet-step1-members.png)
- [4.5.1-create-room-tablet-step2-customize](../../packages/design/screenshots/4.5.1-create-room-tablet-step2-customize.png)

### 4.5.2-member-list

- [4.5.2-member-list-desktop-empty-search](../../packages/design/screenshots/4.5.2-member-list-desktop-empty-search.png)
- [4.5.2-member-list-desktop-populated](../../packages/design/screenshots/4.5.2-member-list-desktop-populated.png)
- [4.5.2-member-list-mobile-empty-search](../../packages/design/screenshots/4.5.2-member-list-mobile-empty-search.png)
- [4.5.2-member-list-mobile-populated](../../packages/design/screenshots/4.5.2-member-list-mobile-populated.png)
- [4.5.2-member-list-tablet-empty-search](../../packages/design/screenshots/4.5.2-member-list-tablet-empty-search.png)
- [4.5.2-member-list-tablet-populated](../../packages/design/screenshots/4.5.2-member-list-tablet-populated.png)

### 4.5.3-invite

- [4.5.3-invite-desktop-copied](../../packages/design/screenshots/4.5.3-invite-desktop-copied.png)
- [4.5.3-invite-desktop-idle](../../packages/design/screenshots/4.5.3-invite-desktop-idle.png)
- [4.5.3-invite-desktop-regenerated](../../packages/design/screenshots/4.5.3-invite-desktop-regenerated.png)
- [4.5.3-invite-mobile-copied](../../packages/design/screenshots/4.5.3-invite-mobile-copied.png)
- [4.5.3-invite-mobile-idle](../../packages/design/screenshots/4.5.3-invite-mobile-idle.png)
- [4.5.3-invite-mobile-regenerated](../../packages/design/screenshots/4.5.3-invite-mobile-regenerated.png)
- [4.5.3-invite-tablet-copied](../../packages/design/screenshots/4.5.3-invite-tablet-copied.png)
- [4.5.3-invite-tablet-idle](../../packages/design/screenshots/4.5.3-invite-tablet-idle.png)
- [4.5.3-invite-tablet-regenerated](../../packages/design/screenshots/4.5.3-invite-tablet-regenerated.png)

### 4.5.4-room-settings

- [4.5.4-room-settings-desktop-1-to-1-variant](../../packages/design/screenshots/4.5.4-room-settings-desktop-1-to-1-variant.png)
- [4.5.4-room-settings-desktop-customize](../../packages/design/screenshots/4.5.4-room-settings-desktop-customize.png)
- [4.5.4-room-settings-desktop-danger-zone](../../packages/design/screenshots/4.5.4-room-settings-desktop-danger-zone.png)
- [4.5.4-room-settings-desktop-leave-room](../../packages/design/screenshots/4.5.4-room-settings-desktop-leave-room.png)
- [4.5.4-room-settings-desktop-media-storage](../../packages/design/screenshots/4.5.4-room-settings-desktop-media-storage.png)
- [4.5.4-room-settings-desktop-members](../../packages/design/screenshots/4.5.4-room-settings-desktop-members.png)
- [4.5.4-room-settings-desktop-moderation](../../packages/design/screenshots/4.5.4-room-settings-desktop-moderation.png)
- [4.5.4-room-settings-desktop-notifications](../../packages/design/screenshots/4.5.4-room-settings-desktop-notifications.png)
- [4.5.4-room-settings-desktop-privacy](../../packages/design/screenshots/4.5.4-room-settings-desktop-privacy.png)
- [4.5.4-room-settings-desktop-profile](../../packages/design/screenshots/4.5.4-room-settings-desktop-profile.png)
- [4.5.4-room-settings-desktop-retention-limits](../../packages/design/screenshots/4.5.4-room-settings-desktop-retention-limits.png)
- [4.5.4-room-settings-desktop-tablet](../../packages/design/screenshots/4.5.4-room-settings-desktop-tablet.png)
- [4.5.4-room-settings-mobile-1-to-1-variant](../../packages/design/screenshots/4.5.4-room-settings-mobile-1-to-1-variant.png)
- [4.5.4-room-settings-mobile-customize](../../packages/design/screenshots/4.5.4-room-settings-mobile-customize.png)
- [4.5.4-room-settings-mobile-danger-zone](../../packages/design/screenshots/4.5.4-room-settings-mobile-danger-zone.png)
- [4.5.4-room-settings-mobile-leave-room](../../packages/design/screenshots/4.5.4-room-settings-mobile-leave-room.png)
- [4.5.4-room-settings-mobile-media-storage](../../packages/design/screenshots/4.5.4-room-settings-mobile-media-storage.png)
- [4.5.4-room-settings-mobile-members](../../packages/design/screenshots/4.5.4-room-settings-mobile-members.png)
- [4.5.4-room-settings-mobile-moderation](../../packages/design/screenshots/4.5.4-room-settings-mobile-moderation.png)
- [4.5.4-room-settings-mobile-notifications](../../packages/design/screenshots/4.5.4-room-settings-mobile-notifications.png)
- [4.5.4-room-settings-mobile-privacy](../../packages/design/screenshots/4.5.4-room-settings-mobile-privacy.png)
- [4.5.4-room-settings-mobile-profile](../../packages/design/screenshots/4.5.4-room-settings-mobile-profile.png)
- [4.5.4-room-settings-mobile-retention-limits](../../packages/design/screenshots/4.5.4-room-settings-mobile-retention-limits.png)
- [4.5.4-room-settings-mobile-tablet](../../packages/design/screenshots/4.5.4-room-settings-mobile-tablet.png)
- [4.5.4-room-settings-tablet-1-to-1-variant](../../packages/design/screenshots/4.5.4-room-settings-tablet-1-to-1-variant.png)
- [4.5.4-room-settings-tablet-customize](../../packages/design/screenshots/4.5.4-room-settings-tablet-customize.png)
- [4.5.4-room-settings-tablet-danger-zone](../../packages/design/screenshots/4.5.4-room-settings-tablet-danger-zone.png)
- [4.5.4-room-settings-tablet-leave-room](../../packages/design/screenshots/4.5.4-room-settings-tablet-leave-room.png)
- [4.5.4-room-settings-tablet-media-storage](../../packages/design/screenshots/4.5.4-room-settings-tablet-media-storage.png)
- [4.5.4-room-settings-tablet-members](../../packages/design/screenshots/4.5.4-room-settings-tablet-members.png)
- [4.5.4-room-settings-tablet-moderation](../../packages/design/screenshots/4.5.4-room-settings-tablet-moderation.png)
- [4.5.4-room-settings-tablet-notifications](../../packages/design/screenshots/4.5.4-room-settings-tablet-notifications.png)
- [4.5.4-room-settings-tablet-privacy](../../packages/design/screenshots/4.5.4-room-settings-tablet-privacy.png)
- [4.5.4-room-settings-tablet-profile](../../packages/design/screenshots/4.5.4-room-settings-tablet-profile.png)
- [4.5.4-room-settings-tablet-retention-limits](../../packages/design/screenshots/4.5.4-room-settings-tablet-retention-limits.png)
- [4.5.4-room-settings-tablet-tablet](../../packages/design/screenshots/4.5.4-room-settings-tablet-tablet.png)

### 4.5.5-nicknames

- [4.5.5-nicknames-desktop-idle](../../packages/design/screenshots/4.5.5-nicknames-desktop-idle.png)
- [4.5.5-nicknames-mobile-idle](../../packages/design/screenshots/4.5.5-nicknames-mobile-idle.png)
- [4.5.5-nicknames-tablet-idle](../../packages/design/screenshots/4.5.5-nicknames-tablet-idle.png)

### 4.5.6-transfer

- [4.5.6-transfer-desktop-accepted-toast](../../packages/design/screenshots/4.5.6-transfer-desktop-accepted-toast.png)
- [4.5.6-transfer-desktop-cancelled-toast](../../packages/design/screenshots/4.5.6-transfer-desktop-cancelled-toast.png)
- [4.5.6-transfer-desktop-initiate](../../packages/design/screenshots/4.5.6-transfer-desktop-initiate.png)
- [4.5.6-transfer-desktop-received-recipient](../../packages/design/screenshots/4.5.6-transfer-desktop-received-recipient.png)
- [4.5.6-transfer-desktop-waiting-owner](../../packages/design/screenshots/4.5.6-transfer-desktop-waiting-owner.png)
- [4.5.6-transfer-mobile-accepted-toast](../../packages/design/screenshots/4.5.6-transfer-mobile-accepted-toast.png)
- [4.5.6-transfer-mobile-cancelled-toast](../../packages/design/screenshots/4.5.6-transfer-mobile-cancelled-toast.png)
- [4.5.6-transfer-mobile-initiate](../../packages/design/screenshots/4.5.6-transfer-mobile-initiate.png)
- [4.5.6-transfer-mobile-received-recipient](../../packages/design/screenshots/4.5.6-transfer-mobile-received-recipient.png)
- [4.5.6-transfer-mobile-waiting-owner](../../packages/design/screenshots/4.5.6-transfer-mobile-waiting-owner.png)
- [4.5.6-transfer-tablet-accepted-toast](../../packages/design/screenshots/4.5.6-transfer-tablet-accepted-toast.png)
- [4.5.6-transfer-tablet-cancelled-toast](../../packages/design/screenshots/4.5.6-transfer-tablet-cancelled-toast.png)
- [4.5.6-transfer-tablet-initiate](../../packages/design/screenshots/4.5.6-transfer-tablet-initiate.png)
- [4.5.6-transfer-tablet-received-recipient](../../packages/design/screenshots/4.5.6-transfer-tablet-received-recipient.png)
- [4.5.6-transfer-tablet-waiting-owner](../../packages/design/screenshots/4.5.6-transfer-tablet-waiting-owner.png)

### 4.5.7-delete-room

- [4.5.7-delete-room-desktop-confirm-enabled](../../packages/design/screenshots/4.5.7-delete-room-desktop-confirm-enabled.png)
- [4.5.7-delete-room-desktop-idle](../../packages/design/screenshots/4.5.7-delete-room-desktop-idle.png)
- [4.5.7-delete-room-mobile-confirm-enabled](../../packages/design/screenshots/4.5.7-delete-room-mobile-confirm-enabled.png)
- [4.5.7-delete-room-mobile-idle](../../packages/design/screenshots/4.5.7-delete-room-mobile-idle.png)
- [4.5.7-delete-room-tablet-confirm-enabled](../../packages/design/screenshots/4.5.7-delete-room-tablet-confirm-enabled.png)
- [4.5.7-delete-room-tablet-idle](../../packages/design/screenshots/4.5.7-delete-room-tablet-idle.png)

### 4.6.1-media-grid

- [4.6.1-media-grid-desktop-empty](../../packages/design/screenshots/4.6.1-media-grid-desktop-empty.png)
- [4.6.1-media-grid-desktop-populated](../../packages/design/screenshots/4.6.1-media-grid-desktop-populated.png)
- [4.6.1-media-grid-desktop-video-hover-preview](../../packages/design/screenshots/4.6.1-media-grid-desktop-video-hover-preview.png)
- [4.6.1-media-grid-mobile-empty](../../packages/design/screenshots/4.6.1-media-grid-mobile-empty.png)
- [4.6.1-media-grid-mobile-populated](../../packages/design/screenshots/4.6.1-media-grid-mobile-populated.png)
- [4.6.1-media-grid-mobile-video-hover-preview](../../packages/design/screenshots/4.6.1-media-grid-mobile-video-hover-preview.png)
- [4.6.1-media-grid-tablet-empty](../../packages/design/screenshots/4.6.1-media-grid-tablet-empty.png)
- [4.6.1-media-grid-tablet-populated](../../packages/design/screenshots/4.6.1-media-grid-tablet-populated.png)
- [4.6.1-media-grid-tablet-video-hover-preview](../../packages/design/screenshots/4.6.1-media-grid-tablet-video-hover-preview.png)

### 4.6.2-documents

- [4.6.2-documents-desktop-empty](../../packages/design/screenshots/4.6.2-documents-desktop-empty.png)
- [4.6.2-documents-desktop-populated](../../packages/design/screenshots/4.6.2-documents-desktop-populated.png)
- [4.6.2-documents-mobile-empty](../../packages/design/screenshots/4.6.2-documents-mobile-empty.png)
- [4.6.2-documents-mobile-populated](../../packages/design/screenshots/4.6.2-documents-mobile-populated.png)
- [4.6.2-documents-tablet-empty](../../packages/design/screenshots/4.6.2-documents-tablet-empty.png)
- [4.6.2-documents-tablet-populated](../../packages/design/screenshots/4.6.2-documents-tablet-populated.png)

### 4.6.3-links

- [4.6.3-links-desktop-empty](../../packages/design/screenshots/4.6.3-links-desktop-empty.png)
- [4.6.3-links-desktop-populated](../../packages/design/screenshots/4.6.3-links-desktop-populated.png)
- [4.6.3-links-mobile-empty](../../packages/design/screenshots/4.6.3-links-mobile-empty.png)
- [4.6.3-links-mobile-populated](../../packages/design/screenshots/4.6.3-links-mobile-populated.png)
- [4.6.3-links-tablet-empty](../../packages/design/screenshots/4.6.3-links-tablet-empty.png)
- [4.6.3-links-tablet-populated](../../packages/design/screenshots/4.6.3-links-tablet-populated.png)

### 4.6.4-media-viewer

- [4.6.4-media-viewer-desktop-image](../../packages/design/screenshots/4.6.4-media-viewer-desktop-image.png)
- [4.6.4-media-viewer-desktop-thumbnail-strip](../../packages/design/screenshots/4.6.4-media-viewer-desktop-thumbnail-strip.png)
- [4.6.4-media-viewer-desktop-video](../../packages/design/screenshots/4.6.4-media-viewer-desktop-video.png)
- [4.6.4-media-viewer-desktop-zoomed](../../packages/design/screenshots/4.6.4-media-viewer-desktop-zoomed.png)
- [4.6.4-media-viewer-mobile-image](../../packages/design/screenshots/4.6.4-media-viewer-mobile-image.png)
- [4.6.4-media-viewer-mobile-thumbnail-strip](../../packages/design/screenshots/4.6.4-media-viewer-mobile-thumbnail-strip.png)
- [4.6.4-media-viewer-mobile-video](../../packages/design/screenshots/4.6.4-media-viewer-mobile-video.png)
- [4.6.4-media-viewer-mobile-zoomed](../../packages/design/screenshots/4.6.4-media-viewer-mobile-zoomed.png)
- [4.6.4-media-viewer-tablet-image](../../packages/design/screenshots/4.6.4-media-viewer-tablet-image.png)
- [4.6.4-media-viewer-tablet-thumbnail-strip](../../packages/design/screenshots/4.6.4-media-viewer-tablet-thumbnail-strip.png)
- [4.6.4-media-viewer-tablet-video](../../packages/design/screenshots/4.6.4-media-viewer-tablet-video.png)
- [4.6.4-media-viewer-tablet-zoomed](../../packages/design/screenshots/4.6.4-media-viewer-tablet-zoomed.png)

### 4.6.5-document-detail

- [4.6.5-document-detail-desktop-code](../../packages/design/screenshots/4.6.5-document-detail-desktop-code.png)
- [4.6.5-document-detail-desktop-file-card](../../packages/design/screenshots/4.6.5-document-detail-desktop-file-card.png)
- [4.6.5-document-detail-desktop-image](../../packages/design/screenshots/4.6.5-document-detail-desktop-image.png)
- [4.6.5-document-detail-desktop-pdf](../../packages/design/screenshots/4.6.5-document-detail-desktop-pdf.png)
- [4.6.5-document-detail-mobile-code](../../packages/design/screenshots/4.6.5-document-detail-mobile-code.png)
- [4.6.5-document-detail-mobile-file-card](../../packages/design/screenshots/4.6.5-document-detail-mobile-file-card.png)
- [4.6.5-document-detail-mobile-image](../../packages/design/screenshots/4.6.5-document-detail-mobile-image.png)
- [4.6.5-document-detail-mobile-pdf](../../packages/design/screenshots/4.6.5-document-detail-mobile-pdf.png)
- [4.6.5-document-detail-tablet-code](../../packages/design/screenshots/4.6.5-document-detail-tablet-code.png)
- [4.6.5-document-detail-tablet-file-card](../../packages/design/screenshots/4.6.5-document-detail-tablet-file-card.png)
- [4.6.5-document-detail-tablet-image](../../packages/design/screenshots/4.6.5-document-detail-tablet-image.png)
- [4.6.5-document-detail-tablet-pdf](../../packages/design/screenshots/4.6.5-document-detail-tablet-pdf.png)

### 4.6.6-link-detail

- [4.6.6-link-detail-desktop-placeholder](../../packages/design/screenshots/4.6.6-link-detail-desktop-placeholder.png)
- [4.6.6-link-detail-desktop-with-og-image](../../packages/design/screenshots/4.6.6-link-detail-desktop-with-og-image.png)
- [4.6.6-link-detail-mobile-placeholder](../../packages/design/screenshots/4.6.6-link-detail-mobile-placeholder.png)
- [4.6.6-link-detail-mobile-with-og-image](../../packages/design/screenshots/4.6.6-link-detail-mobile-with-og-image.png)
- [4.6.6-link-detail-tablet-placeholder](../../packages/design/screenshots/4.6.6-link-detail-tablet-placeholder.png)
- [4.6.6-link-detail-tablet-with-og-image](../../packages/design/screenshots/4.6.6-link-detail-tablet-with-og-image.png)

### 4.7.1-pre-call

- [4.7.1-pre-call-desktop-self-view](../../packages/design/screenshots/4.7.1-pre-call-desktop-self-view.png)
- [4.7.1-pre-call-desktop-video](../../packages/design/screenshots/4.7.1-pre-call-desktop-video.png)
- [4.7.1-pre-call-desktop-voice](../../packages/design/screenshots/4.7.1-pre-call-desktop-voice.png)
- [4.7.1-pre-call-mobile-self-view](../../packages/design/screenshots/4.7.1-pre-call-mobile-self-view.png)
- [4.7.1-pre-call-mobile-video](../../packages/design/screenshots/4.7.1-pre-call-mobile-video.png)
- [4.7.1-pre-call-mobile-voice](../../packages/design/screenshots/4.7.1-pre-call-mobile-voice.png)
- [4.7.1-pre-call-tablet-self-view](../../packages/design/screenshots/4.7.1-pre-call-tablet-self-view.png)
- [4.7.1-pre-call-tablet-video](../../packages/design/screenshots/4.7.1-pre-call-tablet-video.png)
- [4.7.1-pre-call-tablet-voice](../../packages/design/screenshots/4.7.1-pre-call-tablet-voice.png)

### 4.7.2-incoming-call

- [4.7.2-incoming-call-desktop-timeout](../../packages/design/screenshots/4.7.2-incoming-call-desktop-timeout.png)
- [4.7.2-incoming-call-desktop-video](../../packages/design/screenshots/4.7.2-incoming-call-desktop-video.png)
- [4.7.2-incoming-call-desktop-voice](../../packages/design/screenshots/4.7.2-incoming-call-desktop-voice.png)
- [4.7.2-incoming-call-mobile-timeout](../../packages/design/screenshots/4.7.2-incoming-call-mobile-timeout.png)
- [4.7.2-incoming-call-mobile-video](../../packages/design/screenshots/4.7.2-incoming-call-mobile-video.png)
- [4.7.2-incoming-call-mobile-voice](../../packages/design/screenshots/4.7.2-incoming-call-mobile-voice.png)
- [4.7.2-incoming-call-tablet-timeout](../../packages/design/screenshots/4.7.2-incoming-call-tablet-timeout.png)
- [4.7.2-incoming-call-tablet-video](../../packages/design/screenshots/4.7.2-incoming-call-tablet-video.png)
- [4.7.2-incoming-call-tablet-voice](../../packages/design/screenshots/4.7.2-incoming-call-tablet-voice.png)

### 4.7.3-in-call

- [4.7.3-in-call-desktop-controls-faded](../../packages/design/screenshots/4.7.3-in-call-desktop-controls-faded.png)
- [4.7.3-in-call-desktop-video-1to1](../../packages/design/screenshots/4.7.3-in-call-desktop-video-1to1.png)
- [4.7.3-in-call-desktop-video-group-focus](../../packages/design/screenshots/4.7.3-in-call-desktop-video-group-focus.png)
- [4.7.3-in-call-desktop-video-group-grid](../../packages/design/screenshots/4.7.3-in-call-desktop-video-group-grid.png)
- [4.7.3-in-call-desktop-voice-1to1](../../packages/design/screenshots/4.7.3-in-call-desktop-voice-1to1.png)
- [4.7.3-in-call-desktop-voice-group](../../packages/design/screenshots/4.7.3-in-call-desktop-voice-group.png)
- [4.7.3-in-call-mobile-controls-faded](../../packages/design/screenshots/4.7.3-in-call-mobile-controls-faded.png)
- [4.7.3-in-call-mobile-video-1to1](../../packages/design/screenshots/4.7.3-in-call-mobile-video-1to1.png)
- [4.7.3-in-call-mobile-video-group-focus](../../packages/design/screenshots/4.7.3-in-call-mobile-video-group-focus.png)
- [4.7.3-in-call-mobile-video-group-grid](../../packages/design/screenshots/4.7.3-in-call-mobile-video-group-grid.png)
- [4.7.3-in-call-mobile-voice-1to1](../../packages/design/screenshots/4.7.3-in-call-mobile-voice-1to1.png)
- [4.7.3-in-call-mobile-voice-group](../../packages/design/screenshots/4.7.3-in-call-mobile-voice-group.png)
- [4.7.3-in-call-tablet-controls-faded](../../packages/design/screenshots/4.7.3-in-call-tablet-controls-faded.png)
- [4.7.3-in-call-tablet-video-1to1](../../packages/design/screenshots/4.7.3-in-call-tablet-video-1to1.png)
- [4.7.3-in-call-tablet-video-group-focus](../../packages/design/screenshots/4.7.3-in-call-tablet-video-group-focus.png)
- [4.7.3-in-call-tablet-video-group-grid](../../packages/design/screenshots/4.7.3-in-call-tablet-video-group-grid.png)
- [4.7.3-in-call-tablet-voice-1to1](../../packages/design/screenshots/4.7.3-in-call-tablet-voice-1to1.png)
- [4.7.3-in-call-tablet-voice-group](../../packages/design/screenshots/4.7.3-in-call-tablet-voice-group.png)

### 4.7.4-pip

- [4.7.4-pip-desktop-desktop-window](../../packages/design/screenshots/4.7.4-pip-desktop-desktop-window.png)
- [4.7.4-pip-desktop-mobile-native](../../packages/design/screenshots/4.7.4-pip-desktop-mobile-native.png)
- [4.7.4-pip-mobile-desktop-window](../../packages/design/screenshots/4.7.4-pip-mobile-desktop-window.png)
- [4.7.4-pip-mobile-mobile-native](../../packages/design/screenshots/4.7.4-pip-mobile-mobile-native.png)
- [4.7.4-pip-tablet-desktop-window](../../packages/design/screenshots/4.7.4-pip-tablet-desktop-window.png)
- [4.7.4-pip-tablet-mobile-native](../../packages/design/screenshots/4.7.4-pip-tablet-mobile-native.png)

### 4.7.5-call-history

- [4.7.5-call-history-desktop-empty](../../packages/design/screenshots/4.7.5-call-history-desktop-empty.png)
- [4.7.5-call-history-desktop-populated](../../packages/design/screenshots/4.7.5-call-history-desktop-populated.png)
- [4.7.5-call-history-mobile-empty](../../packages/design/screenshots/4.7.5-call-history-mobile-empty.png)
- [4.7.5-call-history-mobile-populated](../../packages/design/screenshots/4.7.5-call-history-mobile-populated.png)
- [4.7.5-call-history-tablet-empty](../../packages/design/screenshots/4.7.5-call-history-tablet-empty.png)
- [4.7.5-call-history-tablet-populated](../../packages/design/screenshots/4.7.5-call-history-tablet-populated.png)

### 4.8.1-session-list

- [4.8.1-session-list-desktop-empty](../../packages/design/screenshots/4.8.1-session-list-desktop-empty.png)
- [4.8.1-session-list-desktop-populated](../../packages/design/screenshots/4.8.1-session-list-desktop-populated.png)
- [4.8.1-session-list-mobile-empty](../../packages/design/screenshots/4.8.1-session-list-mobile-empty.png)
- [4.8.1-session-list-mobile-populated](../../packages/design/screenshots/4.8.1-session-list-mobile-populated.png)
- [4.8.1-session-list-tablet-empty](../../packages/design/screenshots/4.8.1-session-list-tablet-empty.png)
- [4.8.1-session-list-tablet-populated](../../packages/design/screenshots/4.8.1-session-list-tablet-populated.png)

### 4.8.2-session-create

- [4.8.2-session-create-desktop-disclosure-expanded](../../packages/design/screenshots/4.8.2-session-create-desktop-disclosure-expanded.png)
- [4.8.2-session-create-desktop-idle](../../packages/design/screenshots/4.8.2-session-create-desktop-idle.png)
- [4.8.2-session-create-mobile-disclosure-expanded](../../packages/design/screenshots/4.8.2-session-create-mobile-disclosure-expanded.png)
- [4.8.2-session-create-mobile-idle](../../packages/design/screenshots/4.8.2-session-create-mobile-idle.png)
- [4.8.2-session-create-tablet-disclosure-expanded](../../packages/design/screenshots/4.8.2-session-create-tablet-disclosure-expanded.png)
- [4.8.2-session-create-tablet-idle](../../packages/design/screenshots/4.8.2-session-create-tablet-idle.png)

### 4.8.3-session-strip

- [4.8.3-session-strip-desktop-multiple](../../packages/design/screenshots/4.8.3-session-strip-desktop-multiple.png)
- [4.8.3-session-strip-desktop-single](../../packages/design/screenshots/4.8.3-session-strip-desktop-single.png)
- [4.8.3-session-strip-mobile-multiple](../../packages/design/screenshots/4.8.3-session-strip-mobile-multiple.png)
- [4.8.3-session-strip-mobile-single](../../packages/design/screenshots/4.8.3-session-strip-mobile-single.png)
- [4.8.3-session-strip-tablet-multiple](../../packages/design/screenshots/4.8.3-session-strip-tablet-multiple.png)
- [4.8.3-session-strip-tablet-single](../../packages/design/screenshots/4.8.3-session-strip-tablet-single.png)

### 4.8.4-session-bar

- [4.8.4-session-bar-desktop-disclosure-expanded](../../packages/design/screenshots/4.8.4-session-bar-desktop-disclosure-expanded.png)
- [4.8.4-session-bar-desktop-idle](../../packages/design/screenshots/4.8.4-session-bar-desktop-idle.png)
- [4.8.4-session-bar-mobile-disclosure-expanded](../../packages/design/screenshots/4.8.4-session-bar-mobile-disclosure-expanded.png)
- [4.8.4-session-bar-mobile-idle](../../packages/design/screenshots/4.8.4-session-bar-mobile-idle.png)
- [4.8.4-session-bar-tablet-disclosure-expanded](../../packages/design/screenshots/4.8.4-session-bar-tablet-disclosure-expanded.png)
- [4.8.4-session-bar-tablet-idle](../../packages/design/screenshots/4.8.4-session-bar-tablet-idle.png)

### 4.8.5-session-full

- [4.8.5-session-full-desktop-focus](../../packages/design/screenshots/4.8.5-session-full-desktop-focus.png)
- [4.8.5-session-full-desktop-grid](../../packages/design/screenshots/4.8.5-session-full-desktop-grid.png)
- [4.8.5-session-full-mobile-focus](../../packages/design/screenshots/4.8.5-session-full-mobile-focus.png)
- [4.8.5-session-full-mobile-grid](../../packages/design/screenshots/4.8.5-session-full-mobile-grid.png)
- [4.8.5-session-full-tablet-focus](../../packages/design/screenshots/4.8.5-session-full-tablet-focus.png)
- [4.8.5-session-full-tablet-grid](../../packages/design/screenshots/4.8.5-session-full-tablet-grid.png)

### 4.9-modal-blocked-users

- [4.9-modal-blocked-users-desktop-default](../../packages/design/screenshots/4.9-modal-blocked-users-desktop-default.png)
- [4.9-modal-blocked-users-mobile-default](../../packages/design/screenshots/4.9-modal-blocked-users-mobile-default.png)
- [4.9-modal-blocked-users-tablet-default](../../packages/design/screenshots/4.9-modal-blocked-users-tablet-default.png)

### 4.9-modal-delete-account-confirm

- [4.9-modal-delete-account-confirm-desktop-default](../../packages/design/screenshots/4.9-modal-delete-account-confirm-desktop-default.png)
- [4.9-modal-delete-account-confirm-mobile-default](../../packages/design/screenshots/4.9-modal-delete-account-confirm-mobile-default.png)
- [4.9-modal-delete-account-confirm-tablet-default](../../packages/design/screenshots/4.9-modal-delete-account-confirm-tablet-default.png)

### 4.9-modal-devices-list

- [4.9-modal-devices-list-desktop-default](../../packages/design/screenshots/4.9-modal-devices-list-desktop-default.png)
- [4.9-modal-devices-list-mobile-default](../../packages/design/screenshots/4.9-modal-devices-list-mobile-default.png)
- [4.9-modal-devices-list-tablet-default](../../packages/design/screenshots/4.9-modal-devices-list-tablet-default.png)

### 4.9-modal-downloaded-modes

- [4.9-modal-downloaded-modes-desktop-default](../../packages/design/screenshots/4.9-modal-downloaded-modes-desktop-default.png)
- [4.9-modal-downloaded-modes-mobile-default](../../packages/design/screenshots/4.9-modal-downloaded-modes-mobile-default.png)
- [4.9-modal-downloaded-modes-tablet-default](../../packages/design/screenshots/4.9-modal-downloaded-modes-tablet-default.png)

### 4.9-modal-downloaded-voices

- [4.9-modal-downloaded-voices-desktop-default](../../packages/design/screenshots/4.9-modal-downloaded-voices-desktop-default.png)
- [4.9-modal-downloaded-voices-mobile-default](../../packages/design/screenshots/4.9-modal-downloaded-voices-mobile-default.png)
- [4.9-modal-downloaded-voices-tablet-default](../../packages/design/screenshots/4.9-modal-downloaded-voices-tablet-default.png)

### 4.9-modal-emergency-wipe

- [4.9-modal-emergency-wipe-desktop-default](../../packages/design/screenshots/4.9-modal-emergency-wipe-desktop-default.png)
- [4.9-modal-emergency-wipe-mobile-default](../../packages/design/screenshots/4.9-modal-emergency-wipe-mobile-default.png)
- [4.9-modal-emergency-wipe-tablet-default](../../packages/design/screenshots/4.9-modal-emergency-wipe-tablet-default.png)

### 4.9-modal-logout-clear-confirm

- [4.9-modal-logout-clear-confirm-desktop-default](../../packages/design/screenshots/4.9-modal-logout-clear-confirm-desktop-default.png)
- [4.9-modal-logout-clear-confirm-mobile-default](../../packages/design/screenshots/4.9-modal-logout-clear-confirm-mobile-default.png)
- [4.9-modal-logout-clear-confirm-tablet-default](../../packages/design/screenshots/4.9-modal-logout-clear-confirm-tablet-default.png)

### 4.9-modal-logout-confirm

- [4.9-modal-logout-confirm-desktop-default](../../packages/design/screenshots/4.9-modal-logout-confirm-desktop-default.png)
- [4.9-modal-logout-confirm-mobile-default](../../packages/design/screenshots/4.9-modal-logout-confirm-mobile-default.png)
- [4.9-modal-logout-confirm-tablet-default](../../packages/design/screenshots/4.9-modal-logout-confirm-tablet-default.png)

### 4.9-modal-password-change

- [4.9-modal-password-change-desktop-default](../../packages/design/screenshots/4.9-modal-password-change-desktop-default.png)
- [4.9-modal-password-change-mobile-default](../../packages/design/screenshots/4.9-modal-password-change-mobile-default.png)
- [4.9-modal-password-change-tablet-default](../../packages/design/screenshots/4.9-modal-password-change-tablet-default.png)

### 4.9-modal-profile-edit

- [4.9-modal-profile-edit-desktop-default](../../packages/design/screenshots/4.9-modal-profile-edit-desktop-default.png)
- [4.9-modal-profile-edit-mobile-default](../../packages/design/screenshots/4.9-modal-profile-edit-mobile-default.png)
- [4.9-modal-profile-edit-tablet-default](../../packages/design/screenshots/4.9-modal-profile-edit-tablet-default.png)

### 4.9-modal-recovery-codes-regenerate

- [4.9-modal-recovery-codes-regenerate-desktop-default](../../packages/design/screenshots/4.9-modal-recovery-codes-regenerate-desktop-default.png)
- [4.9-modal-recovery-codes-regenerate-mobile-default](../../packages/design/screenshots/4.9-modal-recovery-codes-regenerate-mobile-default.png)
- [4.9-modal-recovery-codes-regenerate-tablet-default](../../packages/design/screenshots/4.9-modal-recovery-codes-regenerate-tablet-default.png)

### 4.9-modal-wallpaper-picker

- [4.9-modal-wallpaper-picker-desktop-default](../../packages/design/screenshots/4.9-modal-wallpaper-picker-desktop-default.png)
- [4.9-modal-wallpaper-picker-mobile-default](../../packages/design/screenshots/4.9-modal-wallpaper-picker-mobile-default.png)
- [4.9-modal-wallpaper-picker-tablet-default](../../packages/design/screenshots/4.9-modal-wallpaper-picker-tablet-default.png)

### 4.9.1-settings-shell

- [4.9.1-settings-shell-desktop-desktop](../../packages/design/screenshots/4.9.1-settings-shell-desktop-desktop.png)
- [4.9.1-settings-shell-desktop-mobile](../../packages/design/screenshots/4.9.1-settings-shell-desktop-mobile.png)
- [4.9.1-settings-shell-desktop-tablet](../../packages/design/screenshots/4.9.1-settings-shell-desktop-tablet.png)
- [4.9.1-settings-shell-mobile-desktop](../../packages/design/screenshots/4.9.1-settings-shell-mobile-desktop.png)
- [4.9.1-settings-shell-mobile-mobile](../../packages/design/screenshots/4.9.1-settings-shell-mobile-mobile.png)
- [4.9.1-settings-shell-mobile-tablet](../../packages/design/screenshots/4.9.1-settings-shell-mobile-tablet.png)
- [4.9.1-settings-shell-tablet-desktop](../../packages/design/screenshots/4.9.1-settings-shell-tablet-desktop.png)
- [4.9.1-settings-shell-tablet-mobile](../../packages/design/screenshots/4.9.1-settings-shell-tablet-mobile.png)
- [4.9.1-settings-shell-tablet-tablet](../../packages/design/screenshots/4.9.1-settings-shell-tablet-tablet.png)

### 4.9.10-appearance

- [4.9.10-appearance-desktop-default](../../packages/design/screenshots/4.9.10-appearance-desktop-default.png)
- [4.9.10-appearance-mobile-default](../../packages/design/screenshots/4.9.10-appearance-mobile-default.png)
- [4.9.10-appearance-tablet-default](../../packages/design/screenshots/4.9.10-appearance-tablet-default.png)

### 4.9.11-extensions

- [4.9.11-extensions-desktop-default](../../packages/design/screenshots/4.9.11-extensions-desktop-default.png)
- [4.9.11-extensions-mobile-default](../../packages/design/screenshots/4.9.11-extensions-mobile-default.png)
- [4.9.11-extensions-tablet-default](../../packages/design/screenshots/4.9.11-extensions-tablet-default.png)

### 4.9.12-sign-out

- [4.9.12-sign-out-desktop-default](../../packages/design/screenshots/4.9.12-sign-out-desktop-default.png)
- [4.9.12-sign-out-mobile-default](../../packages/design/screenshots/4.9.12-sign-out-mobile-default.png)
- [4.9.12-sign-out-tablet-default](../../packages/design/screenshots/4.9.12-sign-out-tablet-default.png)

### 4.9.2-account

- [4.9.2-account-desktop-default](../../packages/design/screenshots/4.9.2-account-desktop-default.png)
- [4.9.2-account-mobile-default](../../packages/design/screenshots/4.9.2-account-mobile-default.png)
- [4.9.2-account-tablet-default](../../packages/design/screenshots/4.9.2-account-tablet-default.png)

### 4.9.3-privacy

- [4.9.3-privacy-desktop-default](../../packages/design/screenshots/4.9.3-privacy-desktop-default.png)
- [4.9.3-privacy-mobile-default](../../packages/design/screenshots/4.9.3-privacy-mobile-default.png)
- [4.9.3-privacy-tablet-default](../../packages/design/screenshots/4.9.3-privacy-tablet-default.png)

### 4.9.4-notifications

- [4.9.4-notifications-desktop-default](../../packages/design/screenshots/4.9.4-notifications-desktop-default.png)
- [4.9.4-notifications-mobile-default](../../packages/design/screenshots/4.9.4-notifications-mobile-default.png)
- [4.9.4-notifications-tablet-default](../../packages/design/screenshots/4.9.4-notifications-tablet-default.png)

### 4.9.5-chats

- [4.9.5-chats-desktop-default](../../packages/design/screenshots/4.9.5-chats-desktop-default.png)
- [4.9.5-chats-mobile-default](../../packages/design/screenshots/4.9.5-chats-mobile-default.png)
- [4.9.5-chats-tablet-default](../../packages/design/screenshots/4.9.5-chats-tablet-default.png)

### 4.9.6-media-storage

- [4.9.6-media-storage-desktop-default](../../packages/design/screenshots/4.9.6-media-storage-desktop-default.png)
- [4.9.6-media-storage-mobile-default](../../packages/design/screenshots/4.9.6-media-storage-mobile-default.png)
- [4.9.6-media-storage-tablet-default](../../packages/design/screenshots/4.9.6-media-storage-tablet-default.png)

### 4.9.7-transcription

- [4.9.7-transcription-desktop-default](../../packages/design/screenshots/4.9.7-transcription-desktop-default.png)
- [4.9.7-transcription-mobile-default](../../packages/design/screenshots/4.9.7-transcription-mobile-default.png)
- [4.9.7-transcription-tablet-default](../../packages/design/screenshots/4.9.7-transcription-tablet-default.png)

### 4.9.8-read-aloud

- [4.9.8-read-aloud-desktop-default](../../packages/design/screenshots/4.9.8-read-aloud-desktop-default.png)
- [4.9.8-read-aloud-mobile-default](../../packages/design/screenshots/4.9.8-read-aloud-mobile-default.png)
- [4.9.8-read-aloud-tablet-default](../../packages/design/screenshots/4.9.8-read-aloud-tablet-default.png)

### 4.9.9-calls

- [4.9.9-calls-desktop-default](../../packages/design/screenshots/4.9.9-calls-desktop-default.png)
- [4.9.9-calls-mobile-default](../../packages/design/screenshots/4.9.9-calls-mobile-default.png)
- [4.9.9-calls-tablet-default](../../packages/design/screenshots/4.9.9-calls-tablet-default.png)

## Appendix B — Component inventory


Generated by `packages/design/scripts/inventory.js`. Source of truth: `packages/ui/components`.
This matrix is consumed by Phase C/D (primitives) and every component-bearing task body.

| Component | File | Attributes | Getters | Test IDs | CSS classes |
|---|---|---|---|---|---|
 | `<auth-account-state>` | `packages/ui/components/auth-account-state.html` | — | `title`, `subtitle`, `hideAction` | `start-over` | `auth-screen`, `auth-card`, `auth-card__title`, `auth-card__subtitle`, `c-btn`, `c-btn--primary`, `auth-submit` | 
 | `<auth-login>` | `packages/ui/components/auth-login.html` | — | `hideError`, `hideRateLimit`, `hideNetworkError`, `submitLabel`, `submitDisabled` | `username-field`, `password-field` | `auth-screen`, `auth-card`, `auth-brand`, `auth-brand__title`, `auth-card__title`, `auth-card__subtitle`, `auth-form`, `c-field__error`, `auth-form__message`, `auth-form__message--rate`, `auth-form__message--network`, `auth-card__links`, `auth-footer` | 
 | `<auth-recover>` | `packages/ui/components/auth-recover.html` | — | `hideError`, `hideMismatch`, `hideRateLimit`, `submitDisabled` | `recover` | `auth-screen`, `auth-card`, `auth-card__title`, `auth-card__subtitle`, `auth-form__message`, `auth-form__message--error`, `auth-form__message--rate`, `c-btn`, `c-btn--primary`, `auth-submit`, `auth-card__links` | 
 | `<auth-recovery-codes>` | `packages/ui/components/auth-recovery-codes.html` | — | `downloadLabel`, `continueDisabled`, `hideConfirmError` | `codes`, `download`, `copy-all`, `confirm`, `continue` | `c-btn`, `c-btn--primary`, `c-btn--secondary`, `c-field`, `c-field__label`, `c-input`, `c-field__error` | 
 | `<auth-register>` | `packages/ui/components/auth-register.html` | — | `hideOwnFields`, `hideGenerateFields`, `altchaState`, `altchaLabel`, `hideAltchaRetry` | `mode-own`, `mode-generate`, `altcha`, `theme-ocean`, `theme-forest`, `reroll`, `create-account` | `auth-screen`, `auth-card`, `auth-card__title`, `auth-section-label`, `c-btn`, `c-btn--secondary`, `c-btn--primary`, `auth-submit`, `auth-card__links` | 
 | `<auth-username-save>` | `packages/ui/components/auth-username-save.html` | — | `copyLabel`, `downloadLabel`, `continueDisabled`, `showHelper`, `hideConfirmError` | `username`, `copy`, `download`, `confirm`, `continue` | `c-btn`, `c-btn--secondary`, `c-field`, `c-field__label`, `c-input`, `c-field__error`, `c-btn--primary` | 
 | `<calls-history>` | `packages/ui/components/calls-history.html` | — | `hideList`, `hideEmpty` | — | `c-avatar`, `c-avatar--md` | 
 | `<calls-in-call>` | `packages/ui/components/calls-in-call.html` | — | `callLayout`, `durationLabel`, `callLabel`, `hideControls` | `remote`, `mic`, `speaker`, `video`, `minimize`, `end` | — | 
 | `<calls-incoming>` | `packages/ui/components/calls-incoming.html` | — | `callKind`, `callTypeLabel`, `hideTimeout` | `decline`, `accept`, `message` | `c-btn`, `c-btn--danger`, `c-btn--primary` | 
 | `<calls-pip>` | `packages/ui/components/calls-pip.html` | — | `pipClass`, `pipLabel` | `pip` | — | 
 | `<calls-pre-call>` | `packages/ui/components/calls-pre-call.html` | — | `callMode`, `callTypeLabel`, `hideSelfView` | `mic`, `camera`, `speaker`, `cancel`, `call` | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<chat-app-shell>` | `packages/ui/components/chat-app-shell.html` | — | `layout`, `hideRail`, `hideNav`, `hideHeader`, `hideBack`, `hideActions`, `hideNew`, `headerTitle` | `rail-avatar`, `back`, `header-title`, `new-chat` | — | 
 | `<chat-attachment-picker>` | `packages/ui/components/chat-attachment-picker.html` | — | `layout`, `hideCamera` | `menu`, `photo`, `video`, `file`, `camera` | — | 
 | `<chat-attachment-preview>` | `packages/ui/components/chat-attachment-preview.html` | — | `thumbState`, `hideStatus`, `statusLabel`, `sendDisabled` | `close`, `thumbnails`, `caption`, `cancel`, `send` | `c-input`, `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<chat-composer>` | `packages/ui/components/chat-composer.html` | — | `hideReply`, `hideEditing`, `hideAttachments`, `hideSlash`, `sendIcon`, `inputValue` | `caption`, `attach`, `emoji`, `tts`, `message`, `send` | `c-input` | 
 | `<chat-context-menu>` | `packages/ui/components/chat-context-menu.html` | — | `menuLabel`, `hideEdit`, `hideOriginal`, `hideRemove` | `copy`, `reply`, `react`, `edit`, `original`, `delete-me`, `remove`, `read-aloud` | — | 
 | `<chat-conversation-list>` | `packages/ui/components/chat-conversation-list.html` | — | `hideSearch`, `hideMobileHeader`, `hideList`, `hideEmpty`, `hideError`, `rowClass`, `rowPreview`, `hideBadge`, `hideMention`, `hideMute` | `primary-row`, `preview` | `c-avatar`, `c-avatar--md`, `c-list__body`, `c-list__name`, `c-list__preview`, `c-list__meta`, `c-list__badge`, `c-list__mention`, `c-list__mute`, `c-list__item`, `c-btn`, `c-btn--primary`, `c-btn--secondary` | 
 | `<chat-edit-history>` | `packages/ui/components/chat-edit-history.html` | — | `sheetClass` | `sheet`, `close` | `c-btn`, `c-btn--secondary` | 
 | `<chat-hover-bar>` | `packages/ui/components/chat-hover-bar.html` | — | `barLabel` | `react`, `reply`, `edit`, `more` | — | 
 | `<chat-message-thread>` | `packages/ui/components/chat-message-thread.html` | — | `hideBody`, `hideDivider`, `hideLoading`, `hideEmpty`, `hideMls`, `hideError`, `hideFab`, `fabLabel`, `bubbleState`, `hideReceipt`, `receipt`, `hideFlag`, `flag`, `hideTombstone`, `hideLocal` | `header-actions`, `own-bubble`, `jump-latest` | — | 
 | `<chat-p2p-member-picker>` | `packages/ui/components/chat-p2p-member-picker.html` | — | `hideOfflineNote`, `offlineCount` | `cancel`, `send` | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<chat-reactions-picker>` | `packages/ui/components/chat-reactions-picker.html` | — | `pickerLabel` | `thumbs-up` | — | 
 | `<chat-slash-palette>` | `packages/ui/components/chat-slash-palette.html` | — | `paletteTitle`, `hideFilter`, `hideCommands`, `hideNoMatches`, `hideSubcommand` | `palette`, `back` | — | 
 | `<curation-document-detail>` | `packages/ui/components/curation-document-detail.html` | — | `previewKind`, `previewLabel`, `docTitle` | — | `c-btn`, `c-btn--primary`, `c-btn--secondary` | 
 | `<curation-documents>` | `packages/ui/components/curation-documents.html` | — | `hideList`, `hideEmpty` | — | — | 
 | `<curation-link-detail>` | `packages/ui/components/curation-link-detail.html` | — | `hideOg`, `hidePlaceholder`, `infoLabel` | `open`, `view-chat` | `c-btn`, `c-btn--primary`, `c-btn--secondary` | 
 | `<curation-links>` | `packages/ui/components/curation-links.html` | — | `hideList`, `hideEmpty` | — | — | 
 | `<curation-media-grid>` | `packages/ui/components/curation-media-grid.html` | — | `hideGrid`, `hideEmpty`, `previewFlag` | — | — | 
 | `<curation-media-viewer>` | `packages/ui/components/curation-media-viewer.html` | — | `mediaState`, `counterLabel`, `mediaLabel`, `hideStrip` | `back`, `counter`, `media` | — | 
 | `<modal-blocked-users>` | `packages/ui/components/modal-blocked-users.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-delete-account-confirm>` | `packages/ui/components/modal-delete-account-confirm.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-devices-list>` | `packages/ui/components/modal-devices-list.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-downloaded-modes>` | `packages/ui/components/modal-downloaded-modes.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-downloaded-voices>` | `packages/ui/components/modal-downloaded-voices.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-emergency-wipe>` | `packages/ui/components/modal-emergency-wipe.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-logout-clear-confirm>` | `packages/ui/components/modal-logout-clear-confirm.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-logout-confirm>` | `packages/ui/components/modal-logout-confirm.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-password-change>` | `packages/ui/components/modal-password-change.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-profile-edit>` | `packages/ui/components/modal-profile-edit.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-recovery-codes-regenerate>` | `packages/ui/components/modal-recovery-codes-regenerate.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<modal-wallpaper-picker>` | `packages/ui/components/modal-wallpaper-picker.html` | — | — | — | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<notice-banner>` | `packages/ui/components/notice-banner.html` | — | `category`, `bannerTitle`, `bannerMessage`, `duration` | `banner`, `dismiss` | — | 
 | `<room-create>` | `packages/ui/components/room-create.html` | — | `hideStepOne`, `hideStepTwo` | `member-search`, `room-name`, `avatar`, `create` | `c-input`, `c-field`, `c-field__label`, `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<room-delete>` | `packages/ui/components/room-delete.html` | — | `deleteDisabled`, `hideHint`, `hintLabel` | `confirm-input`, `cancel`, `delete` | `c-input`, `c-btn`, `c-btn--secondary`, `c-btn--danger` | 
 | `<room-invite>` | `packages/ui/components/room-invite.html` | — | `copyLabel`, `linkLabel`, `expiryLabel` | `qr`, `link`, `copy`, `share`, `regenerate` | `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<room-member-list>` | `packages/ui/components/room-member-list.html` | — | `hideList`, `hideEmpty` | `member-list`, `add-member` | `c-btn`, `c-btn--secondary`, `c-avatar`, `c-avatar--md` | 
 | `<room-nicknames>` | `packages/ui/components/room-nicknames.html` | — | `sheetLabel` | `nick-alice`, `nick-bob`, `nick-carol`, `save` | `c-field`, `c-field__label`, `c-input`, `c-btn`, `c-btn--primary` | 
 | `<room-settings>` | `packages/ui/components/room-settings.html` | — | `drawerClass`, `sectionTitle`, `sectionBody`, `hideMemberRows`, `hideConversation` | `leave` | `c-avatar`, `c-avatar--md`, `c-btn`, `c-btn--secondary` | 
 | `<room-transfer>` | `packages/ui/components/room-transfer.html` | — | `hideInitiate`, `hideWaiting`, `hideReceived`, `hideAccepted`, `hideCancelled` | `confirm`, `cancel`, `decline`, `accept` | `c-btn`, `c-btn--primary`, `c-btn--secondary` | 
 | `<session-bar>` | `packages/ui/components/session-bar.html` | — | `hideDisclosure` | `expand`, `leave`, `help` | — | 
 | `<session-create>` | `packages/ui/components/session-create.html` | — | `hideDisclosureText` | `name`, `icon`, `create`, `disclosure` | `c-field`, `c-field__label`, `c-input`, `c-btn`, `c-btn--secondary`, `c-btn--primary` | 
 | `<session-full>` | `packages/ui/components/session-full.html` | — | `layout`, `focusLabel` | `leave` | — | 
 | `<session-list>` | `packages/ui/components/session-list.html` | — | `hideList`, `hideEmpty` | `new-session`, `join`, `joined` | `c-btn`, `c-btn--primary` | 
 | `<session-strip>` | `packages/ui/components/session-strip.html` | — | `peopleLabel`, `hideSecond` | `join`, `join-second` | — | 
 | `<settings-account>` | `packages/ui/components/settings-account.html` | — | — | — | — | 
 | `<settings-appearance>` | `packages/ui/components/settings-appearance.html` | — | — | — | — | 
 | `<settings-calls>` | `packages/ui/components/settings-calls.html` | — | — | — | — | 
 | `<settings-chats>` | `packages/ui/components/settings-chats.html` | — | — | — | — | 
 | `<settings-extensions>` | `packages/ui/components/settings-extensions.html` | — | — | — | — | 
 | `<settings-media-storage>` | `packages/ui/components/settings-media-storage.html` | — | — | — | — | 
 | `<settings-notifications>` | `packages/ui/components/settings-notifications.html` | — | — | — | — | 
 | `<settings-privacy>` | `packages/ui/components/settings-privacy.html` | — | — | — | — | 
 | `<settings-read-aloud>` | `packages/ui/components/settings-read-aloud.html` | — | — | — | — | 
 | `<settings-shell>` | `packages/ui/components/settings-shell.html` | — | `layout`, `hidePanel`, `panelTitle`, `panelBody` | — | — | 
 | `<settings-sign-out>` | `packages/ui/components/settings-sign-out.html` | — | — | — | — | 
 | `<settings-transcription>` | `packages/ui/components/settings-transcription.html` | — | — | — | — | 
 | `<ui-avatar>` | `packages/ui/components/ui-avatar.html` | `initials`, `label`, `size` | — | — | — | 
 | `<ui-button>` | `packages/ui/components/ui-button.html` | `label`, `variant`, `type`, `disabled` | — | `button` | — | 
 | `<ui-text-field>` | `packages/ui/components/ui-text-field.html` | `label`, `name`, `type`, `placeholder`, `value`, `error`, `invalid`, `autocomplete` | `hideError` | `input` | `c-field`, `c-field__label`, `c-input`, `c-field__error` | 
 | `<ui-toast>` | `packages/ui/components/ui-toast.html` | — | `toastClass`, `toastIcon`, `toastMessage` | `toast` | — | 
 | `<util-empty-state>` | `packages/ui/components/util-empty-state.html` | — | `emptyIcon`, `emptyTitle`, `emptyBody` | — | — | 
 | `<util-error-state>` | `packages/ui/components/util-error-state.html` | — | — | `retry` | `c-btn`, `c-btn--secondary` | 
 | `<util-progress-ring>` | `packages/ui/components/util-progress-ring.html` | — | — | `progress-ring` | — | 
 | `<util-skeleton>` | `packages/ui/components/util-skeleton.html` | — | — | — | — | 
 | `<util-spinner>` | `packages/ui/components/util-spinner.html` | — | — | — | — | 

## Authoring rules confirmed against Coralite 1.5.0

- Getters receive a context object: `({ state }) => ...`. Using `(state) => ...` fails with `CORALITE-E105`.
- `data-testid` values must be static text; binded values are invalid.
- Production builds strip `data-testid` unless `CORALITE_PRESERVE_TESTID=true` is set at build time.
- Component CSS is scoped automatically; global tokens are copied as assets and linked from pages.
