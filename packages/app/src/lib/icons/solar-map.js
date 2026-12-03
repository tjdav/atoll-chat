/**
 * Solar icon import map — tree-shaken.
 *
 * Only icons actually used by the app are imported here. Each import pulls in
 * a single `@solar-icons/static/outline/*` module, so the bundler can tree-shake
 * every unused icon. Do not wildcard-import from `@solar-icons/static`.
 *
 * Canonical names are kebab-case (Solar naming). Values are the SVG markup
 * strings exported by each module as `<PascalCase>OutlineIcon`.
 */
import { ArrowDownOutlineIcon } from '@solar-icons/static/outline/arrow-down'
import { SettingsOutlineIcon } from '@solar-icons/static/outline/settings'
import { ChatRoundLineOutlineIcon } from '@solar-icons/static/outline/chat-round-line'
import { GalleryOutlineIcon } from '@solar-icons/static/outline/gallery'
import { DocumentTextOutlineIcon } from '@solar-icons/static/outline/document-text'
import { LinkOutlineIcon } from '@solar-icons/static/outline/link'
import { PhoneOutlineIcon } from '@solar-icons/static/outline/phone'
import { ShieldKeyholeOutlineIcon } from '@solar-icons/static/outline/shield-keyhole'
import { MenuDotsOutlineIcon } from '@solar-icons/static/outline/menu-dots'
import { HeadphonesRoundOutlineIcon } from '@solar-icons/static/outline/headphones-round'

export const SOLAR_ICONS = Object.freeze({
  'chat-round-line': ChatRoundLineOutlineIcon,
  gallery: GalleryOutlineIcon,
  'document-text': DocumentTextOutlineIcon,
  link: LinkOutlineIcon,
  phone: PhoneOutlineIcon,
  settings: SettingsOutlineIcon,
  'shield-keyhole': ShieldKeyholeOutlineIcon,
  'menu-dots': MenuDotsOutlineIcon,
  'headphones-round': HeadphonesRoundOutlineIcon,
  'arrow-down': ArrowDownOutlineIcon
})

export const CANONICAL_ICONS = Object.freeze(Object.keys(SOLAR_ICONS))