---
name: Atoll Chat
colors:
  surface: '#fcf9f8'
  surface-dim: '#dcd9d9'
  surface-bright: '#fcf9f8'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f6f3f2'
  surface-container: '#f0edec'
  surface-container-high: '#ebe7e7'
  surface-container-highest: '#e5e2e1'
  on-surface: '#1c1b1b'
  on-surface-variant: '#3d4947'
  inverse-surface: '#313030'
  inverse-on-surface: '#f3f0ef'
  outline: '#6c7a77'
  outline-variant: '#bcc9c6'
  surface-tint: '#006a62'
  primary: '#006a62'
  on-primary: '#ffffff'
  primary-container: '#2fb6aa'
  on-primary-container: '#00423d'
  inverse-primary: '#5ddacd'
  secondary: '#1b6966'
  on-secondary: '#ffffff'
  secondary-container: '#a5ede8'
  on-secondary-container: '#216d6a'
  tertiary: '#984627'
  on-tertiary: '#ffffff'
  tertiary-container: '#ee8964'
  on-tertiary-container: '#692306'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#7cf6e9'
  primary-fixed-dim: '#5ddacd'
  on-primary-fixed: '#00201d'
  on-primary-fixed-variant: '#00504a'
  secondary-fixed: '#a8efeb'
  secondary-fixed-dim: '#8cd3cf'
  on-secondary-fixed: '#00201f'
  on-secondary-fixed-variant: '#00504d'
  tertiary-fixed: '#ffdbcf'
  tertiary-fixed-dim: '#ffb59b'
  on-tertiary-fixed: '#380d00'
  on-tertiary-fixed-variant: '#7a3012'
  background: '#fcf9f8'
  on-background: '#1c1b1b'
  surface-variant: '#e5e2e1'
typography:
  display-sm:
    fontFamily: Roboto Flex
    fontSize: 24px
    fontWeight: '700'
    lineHeight: 30px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Roboto Flex
    fontSize: 20px
    fontWeight: '600'
    lineHeight: 26px
    letterSpacing: -0.015em
  headline-md:
    fontFamily: Roboto Flex
    fontSize: 17px
    fontWeight: '600'
    lineHeight: 22px
    letterSpacing: -0.01em
  body-lg:
    fontFamily: Roboto Flex
    fontSize: 15px
    fontWeight: '400'
    lineHeight: 22px
  body-md:
    fontFamily: Roboto Flex
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 18px
  label-md:
    fontFamily: Roboto Flex
    fontSize: 12px
    fontWeight: '500'
    lineHeight: 16px
    letterSpacing: 0.02em
  label-mono:
    fontFamily: Space Mono
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 18px
    letterSpacing: 0.04em
  code-token:
    fontFamily: Space Mono
    fontSize: 16px
    fontWeight: '700'
    lineHeight: 20px
    letterSpacing: 0.08em
rounded:
  sm: 0.25rem
  DEFAULT: 0.5rem
  md: 0.75rem
  lg: 1rem
  xl: 1.5rem
  full: 9999px
spacing:
  gutter: 1rem
  margin: 1rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.75rem
  space-lg: 1rem
  space-xl: 1.5rem
---

## Brand & Style

The design system establishes a focused, high-trust environment engineered specifically for secure communications, verifiable interactions, and critical confirmation flows. The aesthetic fuses functional minimalism with structural modernism: crisp borders, disciplined surfaces, and decisive cryptographic-grade clarity.

### Target Audience & Persona
Built for security-minded professionals, distributed operators, and privacy-conscious team members navigating zero-trust messaging platforms on mobile web interfaces. Interactions prioritize validation, explicit consent, and visual calm under pressure.

### Aesthetic Principles
- **Clarity Over Ornamentation:** Avoid gratuitous gradients, deep synthetic blurs, or ambiguous gestures. Every pixel represents state, security tier, or actionable intent.
- **Micro-Structured Cadence:** Monospaced data displays and verification tokens balance against clean, native system typography for immediate legibility at arm's length.
- **Architectural Calm:** Generous native touch regions anchored to a default 390px viewport width, using deliberate contrast ratios and clinical accents to indicate cryptographically verified states.

## Colors

The palette is engineered around clean aquatic teals contrasted against pristine clinical neutrals to create a definitive sense of cryptographic validation and clear hierarchy.

### Color Tokens & Assignments
- **accent-500 (`#2FB6AA`):** Primary interactive accent, confirmed status badges, active toggle tracks, and highlighted cryptographic fingerprints.
- **accent-700 (`#297370`):** Pressed/hover state for primary actions, structural icons requiring high readability, and key verification headers.
- **surface-0 (`#FFFFFF`):** Default card surfaces, elevated confirmation sheets, and primary dialog containers.
- **surface-1 (`#F5F5F5`):** App shell canvas, inactive segment backgrounds, and code verification block fills.
- **text-primary (`#111111`):** High-contrast headlines, primary labels, and critical confirmation copy.
- **text-muted (`#666666`):** Secondary metadata, timestamps, input placeholders, and peripheral instructional hints.
- **border-1 (`#E0E0E0`):** Hairline perimeter dividers, sheet borders, input container outlines, and segmented control wells.

### Semantic Application
Interactive states maintain strict separation: `#2FB6AA` communicates secure, ready-to-act states, while `#297370` grounds persistent critical actions. Non-interactive metadata remains tethered to `#666666` to preserve visual headspace.

## Typography

The typography scale balances system-level neutrality with monospaced precision. The primary UI leverages clean neo-grotesque proportions to match native mobile operating systems, ensuring low latency in visual parsing.

### Typographic Roles
- **Headlines & Interface Titles (`Roboto Flex` / System fallback):** Set with snug letter tracking to establish immediate authority without occupying excessive vertical budget on constrained mobile viewports.
- **Verification & Numeric Streams (`Space Mono` / Monospace fallback):** Designated for cryptographic key hashes, safety numbers, short authentication codes, and security fingerprints. High character distinction (slashed zeros, clear glyph divergence) prevents misreading critical verification digits.
- **Micro-copy & Captions:** Tuned for absolute minimum 12px rendering at high contrast (`#666666` or `#111111`) to prevent subpixel blur on mobile OLED displays.

## Layout & Spacing

The layout model is optimized strictly around the primary target of a 390px-wide mobile screen (iPhone 14/15/16 baseline width), expanding seamlessly into fluid responsive layouts.

### Screen Layout & Safe Canvas
- **Viewport Constraints:** The base layout spans 390px width with fixed horizontal canvas padding (`margin: 1rem` / 16px).
- **Security Confirmation Gate Architecture:**
  - **Header Region:** 56px height, containing dismissal/back affordance, centered state shield icon, and minimal branding.
  - **Body Scaffolding:** Stacked single-column fluid layout with an 8px baseline rhythm. Critical verification panels span full width inside the safe margin.
  - **Docked Security Action Bar:** Anchored to the mobile viewport bottom with 16px horizontal margin and 16px bottom padding (factoring in dynamic safe-area insets).
- **Grid & Alignment:** Elements align to a continuous vertical flow. Multi-cell layouts (such as split verification digits or binary actions) split evenly with an 8px (`space-sm`) or 12px (`space-md`) gap.

## Elevation & Depth

Visual hierarchy is maintained without heavy skeuomorphic drops or high-radius synthetic blurs. Depth is achieved through disciplined surface layering and hairline borders.

### Surface Hierarchy
1. **Base Layer (`surface-1` - `#F5F5F5`):** Serves as the overarching structural foundation of the chat shell and security screen backdrop.
2. **Interactive Cards & Gate Containers (`surface-0` - `#FFFFFF`):** Elevated purely via crisp perimeter containment using `border-1` (`#E0E0E0`, 1px solid) and a discrete grounding micro-shadow: `0 1px 3px rgba(17, 17, 17, 0.04), 0 1px 2px rgba(17, 17, 17, 0.02)`.
3. **Modal Sheets & Overlays:** Grounded onto backdrop masks using `rgba(17, 17, 17, 0.4)` with surface elevation `0 8px 24px rgba(17, 17, 17, 0.08)`.
4. **Focused Form Fields & Active Cards:** Differentiated by a crisp keyline accent transition from `#E0E0E0` to `accent-500` (`#2FB6AA`) with an optional `0 0 0 1px #2FB6AA` outer ring.

## Shapes

The design system enforces a unified `8px` corner radius across all interactive and modular visual constructs. 

### Implementation Rules
- **Buttons, Text Inputs, and Code Tiles:** Exactly 8px radius (`roundedness: 2`). This creates consistent internal-to-external geometric concentricity.
- **Segmented Controls & Chips:** Follow the 8px external boundary with a 6px nested segment radius to maintain clean 2px interior margins.
- **Confirmation Gate Panels:** Contained in 8px or 12px rounded cards with 1px `#E0E0E0` hairline borders. Never use full pill radiuses for actionable buttons; precise 8px corners signify deliberate structural purpose.

## Components

### Buttons
- **Primary Action (Confirm/Verify):**
  - Height: 48px (full mobile touch target).
  - Background: `accent-500` (`#2FB6AA`), text: `#FFFFFF`, weight: 600, font: 15px.
  - Active/Pressed: `accent-700` (`#297370`).
  - Radius: 8px.
- **Secondary/Cancel Action:**
  - Height: 48px.
  - Background: `surface-0` (`#FFFFFF`), border: 1px solid `border-1` (`#E0E0E0`), text: `text-primary` (`#111111`).
  - Active/Pressed: `surface-1` (`#F5F5F5`).
  - Radius: 8px.

### Code Tiles & Cryptographic Key Displays
- **Key Display Containers:** Modular tiles styled with `surface-1` (`#F5F5F5`) fill, bordered by `border-1` (`#E0E0E0`), radius 8px.
- **Token Format:** Space Mono font, centered, paired in groups of 4 or 6 digits/characters with high visual tracking (`0.08em`).
- **Verified State:** Border shifts to `accent-500` with subtle background tinting (`rgba(47, 182, 170, 0.08)`).

### Segmented Controls
- Container height: 40px, background: `surface-1` (`#F5F5F5`), border: 1px solid `border-1` (`#E0E0E0`), radius: 8px, padding: 2px.
- Active Segment: Background `#FFFFFF`, radius: 6px, text: `text-primary` (`#111111`), micro-shadow `0 1px 2px rgba(0,0,0,0.06)`.
- Inactive Segment: Text `text-muted` (`#666666`), no background.

### Input Fields
- Height: 48px, background: `surface-0` (`#FFFFFF`), border: 1px solid `border-1` (`#E0E0E0`), radius: 8px, padding: 0 16px.
- Text: 15px `text-primary`, placeholder: `text-muted`.
- Focus State: Border transitions to 1.5px solid `accent-500` with no browser-default outline offset.

### Security Confirmation Gate Cards
- Structured container with 16px padding, 8px radius, white surface, and `#E0E0E0` border.
- Features top status banner displaying verification identity, user avatar or fingerprint icon, peer session key comparison string, and dual primary/secondary CTA footer.