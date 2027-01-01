import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { cloneElement, isValidElement, type ReactElement } from 'react';
import { Platform, type ColorValue, type TextProps } from 'react-native';
import { useTheme } from './theme';

/**
 * One icon vocabulary for the whole app: SF Symbols on iOS, Material Symbols on Android (expo-symbols).
 * Screens use semantic names only — never platform symbol names — so icons stay consistent.
 */
const ICONS = {
  home: { ios: 'house.fill', android: 'home' },
  beat: { ios: 'map.fill', android: 'map' },
  customers: { ios: 'storefront.fill', android: 'storefront' },
  sync: { ios: 'arrow.triangle.2.circlepath', android: 'sync' },
  profile: { ios: 'person.crop.circle.fill', android: 'account_circle' },
  attendance: { ios: 'calendar.badge.clock', android: 'event_available' },
  visit: { ios: 'mappin.and.ellipse', android: 'location_on' },
  location: { ios: 'location.fill', android: 'my_location' },
  phone: { ios: 'phone.fill', android: 'call' },
  add: { ios: 'plus', android: 'add' },
  chevronRight: { ios: 'chevron.right', android: 'chevron_right' },
  check: { ios: 'checkmark.circle.fill', android: 'check_circle' },
  circle: { ios: 'circle', android: 'radio_button_unchecked' },
  pending: { ios: 'clock.fill', android: 'schedule' },
  warning: { ios: 'exclamationmark.triangle.fill', android: 'warning' },
  error: { ios: 'xmark.octagon.fill', android: 'error' },
  conflict: { ios: 'arrow.triangle.branch', android: 'call_split' },
  offline: { ios: 'wifi.slash', android: 'wifi_off' },
  online: { ios: 'wifi', android: 'wifi' },
  refresh: { ios: 'arrow.clockwise', android: 'refresh' },
  empty: { ios: 'tray', android: 'inbox' },
  language: { ios: 'globe', android: 'language' },
  biometric: { ios: 'faceid', android: 'fingerprint' },
  lock: { ios: 'lock.fill', android: 'lock' },
  logout: { ios: 'rectangle.portrait.and.arrow.right', android: 'logout' },
  update: { ios: 'arrow.down.app.fill', android: 'system_update' },
  maintenance: { ios: 'wrench.and.screwdriver.fill', android: 'build' },
  device: { ios: 'iphone', android: 'smartphone' },
  info: { ios: 'info.circle.fill', android: 'info' },
  search: { ios: 'magnifyingglass', android: 'search' },
  close: { ios: 'xmark', android: 'close' },
  eye: { ios: 'eye', android: 'visibility' },
  eyeOff: { ios: 'eye.slash', android: 'visibility_off' },
  menu: { ios: 'line.3.horizontal', android: 'menu' },
  bell: { ios: 'bell.fill', android: 'notifications' },
  arrowRight: { ios: 'arrow.right', android: 'arrow_forward' },
  arrowUpRight: { ios: 'arrow.up.right', android: 'north_east' },
  back: { ios: 'chevron.left', android: 'arrow_back' },
  filter: { ios: 'line.3.horizontal.decrease', android: 'filter_list' },
  calendar: { ios: 'calendar', android: 'calendar_today' },
  clock: { ios: 'clock', android: 'schedule' },
  checklist: { ios: 'checklist', android: 'checklist' },
  shield: { ios: 'checkmark.shield.fill', android: 'verified_user' },
  route: { ios: 'point.topleft.down.to.point.bottomright.curvepath', android: 'route' },
  note: { ios: 'note.text', android: 'description' },
  flag: { ios: 'flag.fill', android: 'flag' },
  person: { ios: 'person.fill', android: 'person' },
  team: { ios: 'person.3.fill', android: 'groups' },
  building: { ios: 'building.2.fill', android: 'business' },
  cloudUpload: { ios: 'icloud.and.arrow.up', android: 'cloud_upload' },
  storeAdd: { ios: 'plus.app', android: 'add_business' },
  star: { ios: 'star', android: 'star_outline' },
  starFill: { ios: 'star.fill', android: 'star' },
  checkboxOn: { ios: 'checkmark.square.fill', android: 'check_box' },
  checkboxOff: { ios: 'square', android: 'check_box_outline_blank' },
  chevronDown: { ios: 'chevron.down', android: 'expand_more' },
  chevronUp: { ios: 'chevron.up', android: 'expand_less' },
  approvals: { ios: 'checkmark.seal.fill', android: 'approval' },
  history: { ios: 'clock.arrow.circlepath', android: 'history' },
  target: { ios: 'target', android: 'track_changes' },
  chart: { ios: 'chart.bar.fill', android: 'bar_chart' },
  issue: { ios: 'exclamationmark.bubble.fill', android: 'report' },
  chat: { ios: 'bubble.left.and.bubble.right.fill', android: 'forum' },
  edit: { ios: 'pencil', android: 'edit' },
  // ---- PHASE10 ----
  camera: { ios: 'camera.fill', android: 'photo_camera' },
  photo: { ios: 'photo.on.rectangle', android: 'photo_library' },
  battery: { ios: 'battery.75', android: 'battery_5_bar' },
  document: { ios: 'doc.fill', android: 'description' },
  signature: { ios: 'signature', android: 'draw' },
  qr: { ios: 'qrcode.viewfinder', android: 'qr_code_scanner' },
  flash: { ios: 'flashlight.on.fill', android: 'flashlight_on' },
  pin: { ios: 'mappin.and.ellipse', android: 'pin_drop' },
  task: { ios: 'checkmark.square.fill', android: 'task_alt' },
  // Simulator low: 'receipt' draws nothing on iOS 18.0 — a symbol from iOS 13 instead.
  receipt: { ios: 'doc.text.fill', android: 'receipt_long' },
  leave: { ios: 'sun.max.fill', android: 'beach_access' },
  trash: { ios: 'trash', android: 'delete' },
  settings: { ios: 'gearshape.fill', android: 'settings' },
  map: { ios: 'map', android: 'map' },
  navigate: { ios: 'arrow.triangle.turn.up.right.diamond.fill', android: 'directions' },
  records: { ios: 'tray.full.fill', android: 'inventory_2' },
  form: { ios: 'list.bullet.rectangle', android: 'feed' },
} as const satisfies Record<string, { ios: string; android: string }>;

export type IconName = keyof typeof ICONS;

type Props = {
  name: IconName;
  size?: number;
  color?: ColorValue;
  /** Decorative icons are hidden from screen readers (the default); pass a label for icon-only controls. */
  accessibilityLabel?: string;
} & Pick<SymbolViewProps, 'weight' | 'style'>;

/**
 * P11-M146: on Android a symbol is a letter of a symbol font. The library lets it grow with the phone's text size while the
 * box keeps its size, so from 130 % on the symbol was cut off. Neither grows here (many icons sit in chips and badges of a
 * fixed size); the library offers no setting for it and its scale is not linear on Android 14, so the letter itself is told.
 * A library that draws something else one day is left as it is.
 */
const useSymbol = SymbolView as (p: SymbolViewProps) => ReactElement<{ children?: unknown }> | null;
function AndroidSymbol(props: SymbolViewProps) {
  const box = useSymbol(props);
  const letter = box?.props.children;
  return box && isValidElement<TextProps>(letter) ? cloneElement(box, undefined, cloneElement(letter, { allowFontScaling: false })) : box;
}

export function Icon({ name, size = 22, color, accessibilityLabel, weight, style }: Props) {
  const t = useTheme();
  const n = ICONS[name];
  const Drawn = Platform.OS === 'android' ? AndroidSymbol : SymbolView;
  return (
    <Drawn
      name={{ ios: n.ios, android: n.android, web: n.android } as SymbolViewProps['name']}
      size={size}
      tintColor={(color ?? t.text) as string}
      weight={weight}
      style={[{ width: size, height: size }, style]}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? 'yes' : 'no-hide-descendants'}
    />
  );
}
