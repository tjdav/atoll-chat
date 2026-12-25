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
import { AltArrowDownOutlineIcon } from '@solar-icons/static/outline/alt-arrow-down'
import { ArrowLeftOutlineIcon } from '@solar-icons/static/outline/arrow-left'
import { AltArrowLeftOutlineIcon } from '@solar-icons/static/outline/alt-arrow-left'
import { CopyOutlineIcon } from '@solar-icons/static/outline/copy'
import { EyeOutlineIcon } from '@solar-icons/static/outline/eye'
import { EyeClosedOutlineIcon } from '@solar-icons/static/outline/eye-closed'
import { TrashBinMinimalisticOutlineIcon } from '@solar-icons/static/outline/trash-bin-minimalistic'
import { TrashBinTrashOutlineIcon } from '@solar-icons/static/outline/trash-bin-trash'
import { SettingsOutlineIcon } from '@solar-icons/static/outline/settings'
import { ChatRoundLineOutlineIcon } from '@solar-icons/static/outline/chat-round-line'
import { GalleryOutlineIcon } from '@solar-icons/static/outline/gallery'
import { DocumentTextOutlineIcon } from '@solar-icons/static/outline/document-text'
import { LinkOutlineIcon } from '@solar-icons/static/outline/link'
import { PhoneOutlineIcon } from '@solar-icons/static/outline/phone'
import { ShieldKeyholeOutlineIcon } from '@solar-icons/static/outline/shield-keyhole'
import { MenuDotsOutlineIcon } from '@solar-icons/static/outline/menu-dots'
import { HeadphonesRoundOutlineIcon } from '@solar-icons/static/outline/headphones-round'
import { CloseCircleOutlineIcon } from '@solar-icons/static/outline/close-circle'
import { MicrophoneOutlineIcon } from '@solar-icons/static/outline/microphone'
import { MutedOutlineIcon } from '@solar-icons/static/outline/muted'
import { VolumeLoudOutlineIcon } from '@solar-icons/static/outline/volume-loud'
import { VolumeCrossOutlineIcon } from '@solar-icons/static/outline/volume-cross'
import { PaperclipOutlineIcon } from '@solar-icons/static/outline/paperclip'
import { CheckCircleOutlineIcon } from '@solar-icons/static/outline/check-circle'
import { DangerTriangleOutlineIcon } from '@solar-icons/static/outline/danger-triangle'
import { InfoCircleOutlineIcon } from '@solar-icons/static/outline/info-circle'
import { MinimizeOutlineIcon } from '@solar-icons/static/outline/minimize'
import { MaximizeOutlineIcon } from '@solar-icons/static/outline/maximize'
import { ChatRoundVideoOutlineIcon } from '@solar-icons/static/outline/chat-round-video'
import { CameraOutlineIcon } from '@solar-icons/static/outline/camera'
import { VideocameraOutlineIcon } from '@solar-icons/static/outline/videocamera'
import { VideocameraOffOutlineIcon } from '@solar-icons/static/outline/videocamera-off'
import { HistoryOutlineIcon } from '@solar-icons/static/outline/history'
import { PenOutlineIcon } from '@solar-icons/static/outline/pen'
import { Plane2BoldIcon } from '@solar-icons/static/bold/plane-2'
import { ReplyOutlineIcon } from '@solar-icons/static/outline/reply'
import { SendSquareOutlineIcon } from '@solar-icons/static/outline/send-square'
import { SmileCircleOutlineIcon } from '@solar-icons/static/outline/smile-circle'
import { QuestionCircleOutlineIcon } from '@solar-icons/static/outline/question-circle'
import { AddCircleOutlineIcon } from '@solar-icons/static/outline/add-circle'
import { SunOutlineIcon } from '@solar-icons/static/outline/sun'
import { GamepadOutlineIcon } from '@solar-icons/static/outline/gamepad'
import { PaletteOutlineIcon } from '@solar-icons/static/outline/palette'
import { CupHotOutlineIcon } from '@solar-icons/static/outline/cup-hot'
import { MusicNoteOutlineIcon } from '@solar-icons/static/outline/music-note'
import { ClapperboardPlayOutlineIcon } from '@solar-icons/static/outline/clapperboard-play'
import { CameraRotateOutlineIcon } from '@solar-icons/static/outline/camera-rotate'
import { PipOutlineIcon } from '@solar-icons/static/outline/pip'
import { EndCallOutlineIcon } from '@solar-icons/static/outline/end-call'
import { Grid2x2OutlineIcon } from '@solar-icons/static/outline/grid-2x2'
import { UserSpeakRoundedOutlineIcon } from '@solar-icons/static/outline/user-speak-rounded'
import { PhoneCallingOutlineIcon } from '@solar-icons/static/outline/phone-calling'
// Solid counterparts for the rail's active state.
import { ChatRoundLineBoldIcon } from '@solar-icons/static/bold/chat-round-line'
import { GalleryBoldIcon } from '@solar-icons/static/bold/gallery'
import { DocumentTextBoldIcon } from '@solar-icons/static/bold/document-text'
import { LinkBoldIcon } from '@solar-icons/static/bold/link'
import { PhoneBoldIcon } from '@solar-icons/static/bold/phone'
import { SettingsBoldIcon } from '@solar-icons/static/bold/settings'
import { ShieldKeyholeBoldIcon } from '@solar-icons/static/bold/shield-keyhole'
import { MenuDotsBoldIcon } from '@solar-icons/static/bold/menu-dots'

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
  'arrow-down': ArrowDownOutlineIcon,
  'alt-arrow-down': AltArrowDownOutlineIcon,
  'arrow-left': ArrowLeftOutlineIcon,
  'alt-arrow-left': AltArrowLeftOutlineIcon,
  copy: CopyOutlineIcon,
  eye: EyeOutlineIcon,
  'eye-closed': EyeClosedOutlineIcon,
  'trash-bin-minimalistic': TrashBinMinimalisticOutlineIcon,
  'trash-bin-trash': TrashBinTrashOutlineIcon,
  'close-circle': CloseCircleOutlineIcon,
  microphone: MicrophoneOutlineIcon,
  muted: MutedOutlineIcon,
  'volume-loud': VolumeLoudOutlineIcon,
  'volume-cross': VolumeCrossOutlineIcon,
  paperclip: PaperclipOutlineIcon,
  'check-circle': CheckCircleOutlineIcon,
  'danger-triangle': DangerTriangleOutlineIcon,
  'info-circle': InfoCircleOutlineIcon,
  minimize: MinimizeOutlineIcon,
  maximize: MaximizeOutlineIcon,
  'chat-round-video': ChatRoundVideoOutlineIcon,
  camera: CameraOutlineIcon,
  videocamera: VideocameraOutlineIcon,
  'videocamera-off': VideocameraOffOutlineIcon,
  'send-square': SendSquareOutlineIcon,
  'plane-2': Plane2BoldIcon,
  reply: ReplyOutlineIcon,
  pen: PenOutlineIcon,
  history: HistoryOutlineIcon,
  'smile-circle': SmileCircleOutlineIcon,
  'question-circle': QuestionCircleOutlineIcon,
  'add-circle': AddCircleOutlineIcon,
  sun: SunOutlineIcon,
  gamepad: GamepadOutlineIcon,
  palette: PaletteOutlineIcon,
  'cup-hot': CupHotOutlineIcon,
  'music-note': MusicNoteOutlineIcon,
  'clapperboard-play': ClapperboardPlayOutlineIcon,
  'camera-rotate': CameraRotateOutlineIcon,
  pip: PipOutlineIcon,
  'end-call': EndCallOutlineIcon,
  'grid-2x2': Grid2x2OutlineIcon,
  'user-speak-rounded': UserSpeakRoundedOutlineIcon,
  'phone-calling': PhoneCallingOutlineIcon
})

/** Solid variant per icon name, for active/selected states. */
export const SOLAR_FILLED_ICONS = Object.freeze({
  'chat-round-line': ChatRoundLineBoldIcon,
  gallery: GalleryBoldIcon,
  'document-text': DocumentTextBoldIcon,
  link: LinkBoldIcon,
  phone: PhoneBoldIcon,
  settings: SettingsBoldIcon,
  'shield-keyhole': ShieldKeyholeBoldIcon,
  'menu-dots': MenuDotsBoldIcon
})

export const CANONICAL_ICONS = Object.freeze(Object.keys(SOLAR_ICONS))