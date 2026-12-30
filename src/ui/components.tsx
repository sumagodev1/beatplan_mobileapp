import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
  type StyleProp, type TextInputProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { font, headingLineHeight, radius, shadow, spacing, TOUCH_MIN, useTheme } from './theme';
import { useApp } from '../core/app';
import { attentionTotal, type SyncStatus } from '../core/sync/types';
import { resolveNavigation } from './navItems';
import { Icon, type IconName } from './icons';
import { SkeletonDashboard, SkeletonList } from './skeleton';
import { useDrawer } from './drawerContext';
import { useFocusStatusBar } from './statusBar';
import { measureWindowY } from './keyboard';
import { FirstErrorLine, FirstErrorProvider, useErrorAnchor, useFirstErrorScroll, type FirstError } from './firstError';

/** One ref callback that fills our own ref and the caller's (object or function). */
function bothRefs<T>(own: { current: T | null }, theirs: Ref<T> | undefined) {
  return (r: T | null) => {
    own.current = r;
    if (typeof theirs === 'function') theirs(r);
    else if (theirs) (theirs as { current: T | null }).current = r;
  };
}

/** F4: room kept between a focused field and the keyboard on the iPhone (a button below the field). */
export const KEYBOARD_ROOM_BELOW = TOUCH_MIN + spacing.lg * 2;

/**
 * Screen shell: safe area, offline banner, scrolling body and keyboard handling.
 * - iOS without footer: the ScrollView adjusts its insets for the keyboard by itself.
 * - With a footer, or on Android (edge-to-edge: the window does not resize), a KeyboardAvoidingView with
 *   behavior "padding" keeps the focused field and the footer above the keyboard (Expo keyboard-handling guide).
 *   Android report 1 K1: on Android it gets the window position of the view around it as keyboardVerticalOffset
 *   (ui/keyboard.ts: RN compares a parent-relative frame with the keyboard's window position; the status bar and the
 *   header were left out, so Save stayed behind the keyboard). Simulator report 1 F4: the same on the iPhone.
 * `footer` is a sticky slot for the screen's primary action (always reachable, also with the keyboard open).
 * `header` (usually <ScreenHeader/>) is drawn on the dark brand colour; the body then sits on a light sheet with
 * rounded top corners that overlaps the header.
 * `padded={false}` + `scroll={false}` hands the full sheet to a list (FlatList screens).
 */
export function Screen({ children, scroll = true, edges = ['top'], testID, footer, header, padded = true, scrollRef, offline, firstError }: {
  children: ReactNode; scroll?: boolean; edges?: Edge[]; testID?: string; footer?: ReactNode; header?: ReactNode; padded?: boolean;
  /**
   * What the offline banner says on a screen whose work is not queued (online-only steps): the default promises that the
   * work syncs automatically, which would contradict the screen (simulator part 2).
   */
  offline?: { text: string; testID: string };
  /** Lets a screen bring a section into view (simulator M11: the Complete form opening below the fold). */
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
  /** After a refused submit: scrolls to the first field with an error and names it above the footer's button (ui/firstError). */
  firstError?: FirstError;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const ios = Platform.OS === 'ios';
  useFocusStatusBar(header ? 'light' : 'auto');
  const pad = padded ? spacing.lg : 0;
  // Android report 1 K3: edge-to-edge — without a footer (which keeps the bottom edge) and outside the tabs (whose bar
  // keeps it), the last line ends above the navigation bar. Android only; iOS unchanged.
  const inTabs = !!useDrawer();
  const navBar = !ios && !footer && !edges.includes('bottom') && !inTabs ? insets.bottom : 0;
  // K1 / F4: where the keyboard-avoiding area starts in the window (Android and iOS)
  const [windowY, setWindowY] = useState(0);
  const around = useRef<ComponentRef<typeof View>>(null);
  const measureAround = useCallback(() => measureWindowY(around.current, setWindowY), []);
  // F4 (iPhone, no footer): the scroll view's own keyboard insets only bring the caret into view (a note field showed
  // one line, its button stayed hidden). When the keyboard is shown the focused field is scrolled up so that its bottom
  // and the space of a button below it are above the keyboard — with the scroll view's window position, which RN's
  // helper leaves out (the same parent-relative fault as K1).
  const scroller = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const setScroller = useMemo(() => bothRefs(scroller, scrollRef), [scrollRef]);
  const trackScroll = useFirstErrorScroll(firstError, scroller);
  useEffect(() => {
    if (!ios || footer || !scroll) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      const input = TextInput.State.currentlyFocusedInput();
      const sv = scroller.current;
      if (!input || !sv) return;
      measureWindowY(sv as never, (y) => sv.scrollResponderScrollNativeHandleToKeyboard(input as never, y + KEYBOARD_ROOM_BELOW, true));
    });
    return () => sub.remove();
  }, [ios, footer, scroll]);
  const body = scroll ? (
    <ScrollView
      ref={setScroller}
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: pad, paddingTop: header ? spacing.xl : pad, gap: spacing.md, paddingBottom: (footer ? spacing.lg : spacing.xxl) + navBar }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={ios ? 'interactive' : 'on-drag'}
      automaticallyAdjustKeyboardInsets={ios && !footer}
      {...trackScroll}
    >
      <FirstErrorProvider first={firstError}>{children}</FirstErrorProvider>
    </ScrollView>
  ) : (
    <View style={{ flex: 1, padding: pad, paddingTop: header && padded ? spacing.xl : pad, paddingBottom: pad + navBar, gap: spacing.md }}>{children}</View>
  );
  const footerView = footer ? (
    <View testID={testID ? `${testID}-footer` : undefined} style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.md, gap: spacing.sm, backgroundColor: t.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, ...shadow(t, 'float') }}>
      {firstError ? <FirstErrorLine first={firstError} testID={testID ? `${testID}-first-error` : undefined} /> : null}
      {footer}
    </View>
  ) : null;
  const avoid = !!footer || !ios;
  // F4: the measured offset on iOS too (the same parent-relative frame left the header out: Save stayed hidden)
  const content = !avoid ? (
    body
  ) : (
    <View ref={around} onLayout={measureAround} style={{ flex: 1 }} testID={testID ? `${testID}-keyboard-area` : undefined}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={windowY} style={{ flex: 1 }}>
        {body}
        {footerView}
      </KeyboardAvoidingView>
    </View>
  );
  const bottomEdges: Edge[] = footer && !edges.includes('bottom') ? [...edges, 'bottom'] : edges;

  if (header) {
    return (
      <View style={{ flex: 1, backgroundColor: t.hero }} testID={testID}>
        <View style={{ paddingTop: edges.includes('top') ? insets.top : 0, paddingBottom: radius.sheet }}>{header}</View>
        <SafeAreaView
          edges={bottomEdges.filter((e) => e !== 'top')}
          style={{ flex: 1, marginTop: -radius.sheet, backgroundColor: footer ? t.surface : t.sheet, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, overflow: 'hidden' }}
        >
          <View style={{ flex: 1, backgroundColor: t.sheet }}>
            <OfflineBanner text={offline?.text} testID={offline?.testID} />
            {content}
          </View>
        </SafeAreaView>
      </View>
    );
  }
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: footer ? t.surface : t.bg }} edges={bottomEdges} testID={testID}>
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <OfflineBanner text={offline?.text} testID={offline?.testID} />
        {content}
      </View>
    </SafeAreaView>
  );
}

/** Round button on the dark header (back, menu, more). Translucent white fill, white icon, ≥ 48 target. */
export function HeaderButton({ icon, label, onPress, testID, tone = 'hero' }: { icon: IconName; label: string; onPress: () => void; testID?: string; tone?: 'hero' | 'surface' }) {
  const t = useTheme();
  const hero = tone === 'hero';
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        { width: TOUCH_MIN, height: TOUCH_MIN, borderRadius: TOUCH_MIN / 2, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.75 : 1 },
        hero ? { backgroundColor: t.heroButton } : { backgroundColor: t.surface, ...shadow(t) },
      ]}
    >
      <Icon name={icon} size={20} color={hero ? t.onHero : t.text} />
    </Pressable>
  );
}

/**
 * Opens the drawer; renders nothing where there is no drawer (outside the signed-in tabs). When the tenant's tab limit
 * moved Sync into the drawer, the attention badge moves to this button (and to the drawer row).
 */
export function MenuButton({ tone = 'hero' }: { tone?: 'hero' | 'surface' }) {
  const drawer = useDrawer();
  const { t } = useTranslation();
  const theme = useTheme();
  const syncBadge = useDrawerSyncBadge();
  // PHASE9 §10.2: unread notifications (drawer row) add to the menu button badge.
  // Review L9: the navigation is resolved once per bootstrap, not inside a selector on every store change.
  const bootstrap = useApp((s) => s.bootstrap);
  const notificationsInDrawer = useMemo(() => resolveNavigation(bootstrap).drawer.some((e) => e.key === 'notifications'), [bootstrap]);
  const unreadCount = useApp((s) => s.notificationsUnread);
  const unread = notificationsInDrawer ? unreadCount : 0;
  const badge = syncBadge + unread;
  if (!drawer) return null;
  const label = [t('drawer.open'), syncBadge ? t('tabs.badge', { count: syncBadge }) : null, unread ? t('notifications.unreadCount', { count: unread }) : null].filter(Boolean).join(', ');
  return (
    <View>
      <HeaderButton testID="drawer-open" icon="menu" label={label} onPress={drawer.open} tone={tone} />
      {badge ? <CountBadge testID="drawer-open-badge" count={badge} border={theme.hero} /> : null}
    </View>
  );
}

/** Sync attention count when Sync is a drawer row (not a tab); 0 otherwise. Work on hold is not counted. */
export function useDrawerSyncBadge(): number {
  const bootstrap = useApp((s) => s.bootstrap);
  const syncInDrawer = useMemo(() => resolveNavigation(bootstrap).drawer.some((e) => e.key === 'sync'), [bootstrap]);
  const attention = useApp((s) => attentionTotal(s.counts));
  return syncInDrawer ? attention : 0;
}

/** Small red count bubble (tab bar, menu button, drawer row). */
export function CountBadge({ count, border, testID, inline }: { count: number; border: string; testID?: string; inline?: boolean }) {
  const t = useTheme();
  return (
    <View
      testID={testID}
      style={[
        { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: t.danger, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: border },
        inline ? null : { position: 'absolute', top: -4, right: -4 },
      ]}
    >
      {/* Sim run 2 L6: a fixed 18 pt bubble — the number keeps its size at the largest text sizes (was clipped). */}
      <Text allowFontScaling={false} numberOfLines={1} style={{ color: t.onDanger, fontSize: 10, lineHeight: 12, fontWeight: '800' }}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

/**
 * Dark brand header: round back/menu button, optional right action, large white title, subtitle and an
 * optional slot below (search + filter). Pass it to <Screen header={...}/>.
 */
/**
 * Headings are already large (24–30 pt): like iOS large titles they stop growing at 1.4× so that, at the
 * accessibility text sizes, a header does not fill most of the screen. Body text keeps full Dynamic Type.
 * The header is fixed above the scrolling sheet, so every text in it (subtitle, hero details) uses this cap too:
 * at the largest sizes an uncapped header covered the whole screen and the sheet could not be reached.
 */
export const HEADING_MAX_FONT_SCALE = 1.4;

/** Simulator M4: true inside the dark brand header — ghost buttons there use the on-hero colour. */
const OnHeroContext = createContext(false);

export function ScreenHeader({ title, subtitle, onBack, backTestID, menu, right, children }: {
  title: string; subtitle?: string | null; onBack?: () => void; backTestID?: string; menu?: boolean; right?: ReactNode; children?: ReactNode;
}) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const left = onBack ? <HeaderButton testID={backTestID} icon="back" label={tr('common.back')} onPress={onBack} /> : menu ? <MenuButton /> : null;
  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.lg, gap: spacing.md }}>
      {left || right ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: TOUCH_MIN }}>
          {left ?? <View />}
          {right ?? null}
        </View>
      ) : null}
      <View style={{ gap: spacing.xs }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: t.onHero, fontSize: font.xxl, lineHeight: headingLineHeight(font.xxl, i18n.language), fontWeight: '800' }}>{title}</Text>
        {subtitle ? <Text maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: t.onHeroMuted, fontSize: font.md, lineHeight: 22 }}>{subtitle}</Text> : null}
      </View>
      <OnHeroContext.Provider value>{children}</OnHeroContext.Provider>
    </View>
  );
}

/** Rounded white search field with a separate rounded filter button (the button is optional). */
export function SearchBar({ value, onChangeText, placeholder, label, testID, onFilter, filterActive, filterTestID, filterLabel }: {
  value: string; onChangeText: (v: string) => void; placeholder: string; label: string; testID?: string;
  onFilter?: () => void; filterActive?: boolean; filterTestID?: string; filterLabel?: string;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: t.surface, borderRadius: radius.lg, paddingHorizontal: spacing.md, minHeight: 52 }}>
        <Icon name="search" size={18} color={t.textMuted} />
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          placeholder={placeholder}
          placeholderTextColor={t.textMuted}
          value={value}
          onChangeText={onChangeText}
          autoCorrect={false}
          returnKeyType="search"
          style={{ flex: 1, minHeight: 52, fontSize: font.md, color: t.text }}
        />
        {value ? (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.clearSearch')} onPress={() => onChangeText('')} hitSlop={12} style={{ minHeight: TOUCH_MIN, justifyContent: 'center' }}>
            <Icon name="close" size={16} color={t.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {onFilter ? (
        <Pressable
          testID={filterTestID}
          accessibilityRole="button"
          accessibilityLabel={filterLabel}
          accessibilityState={{ expanded: !!filterActive }}
          onPress={onFilter}
          style={({ pressed }) => ({
            width: 52, height: 52, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center',
            backgroundColor: filterActive ? t.primaryBg : t.surface, opacity: pressed ? 0.8 : 1,
          })}
        >
          <Icon name="filter" size={20} color={t.primaryText} />
        </Pressable>
      ) : null}
    </View>
  );
}

export const OFFLINE_BANNER_MAX_FONT_SCALE = 1.3;
export const OFFLINE_BANNER_LINES = 3;
export function OfflineBanner({ text, testID = 'offline-banner' }: { text?: string; testID?: string } = {}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const online = useApp((s) => s.online);
  if (online) return null;
  return (
    // Simulator round 4 L2: at the largest text size the banner stays a strip (text scale capped, at most 3 lines; the
    // whole sentence is its accessibility label), never half the screen.
    <View accessibilityRole="alert" accessibilityLabel={text ?? tr('network.offline')} testID={testID} style={{ backgroundColor: t.warningBg, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <Icon name="offline" size={18} color={t.warning} />
      <Text testID={`${testID}-text`} numberOfLines={OFFLINE_BANNER_LINES} maxFontSizeMultiplier={OFFLINE_BANNER_MAX_FONT_SCALE} style={{ flex: 1, color: t.warning, fontSize: font.sm, fontWeight: '600', lineHeight: 20 }}>{text ?? tr('network.offline')}</Text>
    </View>
  );
}

export function Title({ children }: { children: ReactNode }) {
  const t = useTheme();
  const { i18n } = useTranslation();
  return <Text accessibilityRole="header" maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ fontSize: font.xl, lineHeight: headingLineHeight(font.xl, i18n.language, 1.3), fontWeight: '800', color: t.text }}>{children}</Text>;
}
/** Body text line height: 1.5 × the font size, so Devanagari matras (hi / mr) never clip on long paragraphs. */
export const BODY_LINE_HEIGHT = font.md * 1.5;
export function Body({ children, muted, style, testID, accessibilityLabel }: {
  children: ReactNode; muted?: boolean; style?: StyleProp<TextStyle>; testID?: string; accessibilityLabel?: string;
}) {
  const t = useTheme();
  return <Text testID={testID} accessibilityLabel={accessibilityLabel} style={[{ fontSize: font.md, color: muted ? t.textMuted : t.text, lineHeight: BODY_LINE_HEIGHT }, style]}>{children}</Text>;
}

/**
 * Small muted section header (Profile cards). Upper case + letter spacing only for Latin-script languages:
 * letter spacing on Devanagari (hi / mr) can split conjunct clusters on some Android versions.
 */
export function sectionLabelStyle(lang: string): TextStyle {
  const latin = !lang || lang === 'en' || lang.startsWith('en-');
  return { fontSize: font.xs, fontWeight: '800', ...(latin ? { letterSpacing: 0.6, textTransform: 'uppercase' } : null) };
}
export function SectionLabel({ text, testID }: { text: string; testID?: string }) {
  const t = useTheme();
  const { i18n } = useTranslation();
  return <Text testID={testID} accessibilityRole="header" style={[{ color: t.textMuted }, sectionLabelStyle(i18n.language)]}>{text}</Text>;
}

/** Section heading with an optional trailing link ("See all →"). */
export function SectionTitle({ title, action }: { title: string; action?: { label: string; onPress: () => void; testID?: string } }) {
  const t = useTheme();
  const { i18n } = useTranslation();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.sm }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ flexShrink: 1, fontSize: font.lg, lineHeight: headingLineHeight(font.lg, i18n.language, 1.3), fontWeight: '800', color: t.text }}>{title}</Text>
      {action ? <LinkText label={action.label} onPress={action.onPress} testID={action.testID} /> : null}
    </View>
  );
}

/** Inline brand link with a trailing arrow ("Learn more →"). */
export function LinkText({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) {
  const t = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole="link" accessibilityLabel={label} onPress={onPress} hitSlop={8} style={({ pressed }) => ({ minHeight: TOUCH_MIN, flexDirection: 'row', alignItems: 'center', gap: 4, opacity: pressed ? 0.7 : 1 })}>
      <Text style={{ color: t.primaryText, fontWeight: '700', fontSize: font.sm }}>{label}</Text>
      <Icon name="arrowRight" size={14} color={t.primaryText} />
    </Pressable>
  );
}

type ButtonProps = {
  title: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean; loading?: boolean; testID?: string; style?: ViewStyle; accessibilityHint?: string;
  /** Leading icon (decorative; the title is the accessible name). */
  icon?: IconName;
};
export function Button({ title, onPress, variant = 'primary', disabled, loading, testID, style, accessibilityHint, icon }: ButtonProps) {
  const t = useTheme();
  const bg = { primary: t.primary, secondary: t.surface, danger: t.danger, ghost: 'transparent' }[variant];
  const onHero = useContext(OnHeroContext);
  const fg = variant === 'primary' ? t.onPrimary : variant === 'danger' ? t.onDanger : variant === 'ghost' ? (onHero ? t.onHero : t.primaryText) : t.primaryText;
  const inactive = disabled || loading;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: inactive ? 0.5 : pressed ? 0.85 : 1 },
        variant === 'secondary' && { borderWidth: 1.5, borderColor: t.primarySoft },
        variant === 'ghost' && onHero && { borderWidth: 1, borderColor: t.onHeroMuted },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, maxWidth: '100%' }}>
          {icon ? <Icon name={icon} size={20} color={fg} /> : null}
          <Text style={{ flexShrink: 1, color: fg, fontSize: font.md, lineHeight: font.md * 1.4, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function TextField({ label, error, testID, onFocus, onBlur, style, ...rest }: TextInputProps & { label: string; error?: string | null; testID?: string }) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  const anchor = useErrorAnchor(label, !!error);
  return (
    <View ref={anchor} collapsable={false} style={{ gap: spacing.xs }}>
      <Text style={{ fontSize: font.sm, fontWeight: '700', color: t.text }}>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        placeholderTextColor={t.textMuted}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        style={[styles.input, { borderColor: error ? t.danger : focused ? t.primary : t.border, color: t.text, backgroundColor: t.surface }, rest.multiline && { paddingTop: spacing.md, minHeight: 96, textAlignVertical: 'top' }, style]}
        {...rest}
      />
      {error ? <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );
}

export function Card({ children, onPress, testID, accessibilityLabel, accessibilityHint, selected, style }: {
  children: ReactNode; onPress?: () => void; testID?: string; accessibilityLabel?: string; accessibilityHint?: string;
  /** Tappable choice cards (e.g. language): announced as selected / not selected. */
  selected?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const base: ViewStyle = { backgroundColor: t.surface, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm, ...shadow(t) };
  const sel: ViewStyle | null = selected ? { borderWidth: 2, borderColor: t.primary } : null;
  if (!onPress) return <View style={[base, sel, style]} testID={testID}>{children}</View>;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityHint={accessibilityHint} accessibilityState={selected === undefined ? undefined : { selected }} onPress={onPress} style={({ pressed }) => [base, sel, { minHeight: TOUCH_MIN, opacity: pressed ? 0.92 : 1, transform: [{ scale: pressed ? 0.99 : 1 }] }, style]}>
      {children}
    </Pressable>
  );
}

/** Rounded-square tinted icon chip (teal line icon on pale mint). */
export function IconChip({ name, size = 44, tone = 'primary' }: { name: IconName; size?: number; tone?: 'primary' | 'danger' | 'warning' | 'success' | 'hero' }) {
  const t = useTheme();
  const [bg, fg] = {
    primary: [t.primaryBg, t.primaryText], danger: [t.dangerBg, t.danger], warning: [t.warningBg, t.warning], success: [t.successBg, t.success], hero: [t.heroButton, t.onHero],
  }[tone];
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.32, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={name} size={size * 0.46} color={fg} />
    </View>
  );
}

/** Round white button with a brand arrow, used on hero cards and the sticky CTA bar. */
export function ArrowCircle({ size = 48, icon = 'arrowUpRight' }: { size?: number; icon?: IconName }) {
  const t = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={size * 0.42} color={t.hero} />
    </View>
  );
}

/** Stat tile inside a card: pale-mint rounded tile, teal icon, bold value, small unit/label. */
export function StatTile({ icon, value, label, testID, tone = 'primary' }: { icon: IconName; value: string | number; label: string; testID?: string; tone?: 'primary' | 'warning' | 'danger' }) {
  const t = useTheme();
  const { i18n } = useTranslation();
  const [bg, fg] = { primary: [t.primaryBg, t.primaryText], warning: [t.warningBg, t.warning], danger: [t.dangerBg, t.danger] }[tone];
  return (
    <View testID={testID} accessible accessibilityLabel={`${label}: ${value}`} style={{ flex: 1, backgroundColor: bg, borderRadius: radius.md, paddingVertical: spacing.md, paddingHorizontal: spacing.sm, gap: spacing.xs, alignItems: 'flex-start' }}>
      <Icon name={icon} size={20} color={fg} />
      <Text style={{ color: t.text, fontSize: font.xl, fontWeight: '800', lineHeight: headingLineHeight(font.xl, i18n.language, 1.2) }}>{value}</Text>
      <Text numberOfLines={2} style={{ color: t.textMuted, fontSize: font.xs, lineHeight: 16, fontWeight: '600' }}>{label}</Text>
    </View>
  );
}

/** Quick-access shortcut: rounded-square outlined tile with a brand icon and a small label under it. */
export function QuickAction({ icon, label, onPress, testID, badge }: { icon: IconName; label: string; onPress: () => void; testID?: string; badge?: number }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge}` : label}
      onPress={onPress}
      style={({ pressed }) => ({ flex: 1, alignItems: 'center', gap: spacing.sm, minHeight: TOUCH_MIN, opacity: pressed ? 0.75 : 1 })}
    >
      <View style={{ width: 60, height: 60, borderRadius: radius.lg, borderWidth: 1.5, borderColor: t.primarySoft, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={24} color={t.primaryText} />
        {badge ? (
          <View style={{ position: 'absolute', top: -6, right: -6, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: t.danger, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: t.onDanger, fontSize: 11, fontWeight: '800' }}>{badge > 99 ? '99+' : badge}</Text>
          </View>
        ) : null}
      </View>
      <Text numberOfLines={2} style={{ color: t.text, fontSize: font.xs, lineHeight: 16, fontWeight: '600', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
}

export function Pill({ label, tone = 'neutral', testID, icon }: { label: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'primary'; testID?: string; icon?: IconName }) {
  const t = useTheme();
  const map = {
    neutral: [t.neutralBg, t.textMuted], success: [t.successBg, t.success], warning: [t.warningBg, t.warning],
    danger: [t.dangerBg, t.danger], info: [t.infoBg, t.info], primary: [t.primaryBg, t.primaryText],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <View testID={testID} style={{ backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: spacing.sm + 2, paddingVertical: 4, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      {icon ? <Icon name={icon} size={12} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: font.xs, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}

const SYNC_TONE: Record<SyncStatus, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  NOT_SYNCED: 'neutral', QUEUED: 'warning', SYNCING: 'info', SYNCED: 'success', FAILED: 'danger', CONFLICT: 'danger', BLOCKED_BY_POLICY: 'danger',
};
const SYNC_ICON: Record<SyncStatus, IconName> = {
  NOT_SYNCED: 'pending', QUEUED: 'pending', SYNCING: 'sync', SYNCED: 'check', FAILED: 'error', CONFLICT: 'conflict', BLOCKED_BY_POLICY: 'warning',
};
/**
 * Per-item sync badge (icon + colour + text, never colour alone). `held`: kept until the organization turns a
 * feature / the subscription back on → neutral info "On hold", never red (M-M1).
 */
export function SyncBadge({ status, held = false }: { status: SyncStatus; held?: boolean }) {
  const { t } = useTranslation();
  if (held) return <Pill testID="sync-HELD" icon="pending" label={t('status.HELD')} tone="info" />;
  return <Pill testID={`sync-${status}`} icon={SYNC_ICON[status]} label={t(`status.${status}`)} tone={SYNC_TONE[status]} />;
}

/**
 * Loading state. `list` / `dashboard` show skeletons shaped like the content (preferred for screens);
 * `spinner` is for small detail screens where the shape is unknown.
 */
export function Loading({ variant = 'spinner', count }: { variant?: 'spinner' | 'list' | 'dashboard'; count?: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (variant === 'list') return <SkeletonList count={count} />;
  if (variant === 'dashboard') return <SkeletonDashboard />;
  return (
    <View style={[styles.center, { backgroundColor: t.bg }]} accessibilityLabel={tr('common.loading')}>
      <ActivityIndicator size="large" color={t.primary} />
      <Text style={{ color: t.textMuted }}>{tr('common.loading')}</Text>
    </View>
  );
}
function IconBubble({ name, color, bg }: { name: IconName; color: string; bg: string }) {
  return (
    <View style={{ width: 76, height: 76, borderRadius: 26, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={name} size={32} color={color} />
    </View>
  );
}

export function Empty({ message, icon = 'empty', action }: { message: string; icon?: IconName; action?: { title: string; onPress: () => void } }) {
  const t = useTheme();
  return (
    <View style={styles.center} testID="empty-state">
      <IconBubble name={icon} color={t.primaryText} bg={t.primaryBg} />
      <Text style={{ color: t.textMuted, fontSize: font.md, lineHeight: 22, textAlign: 'center' }}>{message}</Text>
      {action ? <Button title={action.title} onPress={action.onPress} variant="secondary" /> : null}
    </View>
  );
}
export function ErrorView({ message, onRetry, action }: { message: string; onRetry?: () => void; action?: { title: string; onPress: () => void; testID?: string } }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={[styles.center, { backgroundColor: t.bg }]} accessibilityRole="alert" testID="error-state">
      <IconBubble name="error" color={t.danger} bg={t.dangerBg} />
      <Text style={{ color: t.danger, fontSize: font.md, lineHeight: 22, textAlign: 'center' }}>{message}</Text>
      {onRetry ? <Button title={tr('common.retry')} icon="refresh" onPress={onRetry} variant="secondary" /> : null}
      {action ? <Button testID={action.testID} title={action.title} onPress={action.onPress} variant={onRetry ? 'ghost' : 'secondary'} /> : null}
    </View>
  );
}

/**
 * Single-choice chips for tenant masters (large targets, works one-handed). `label` is always the radiogroup's
 * accessible name; `hideLabel` keeps it for screen readers only (e.g. a segmented switcher in a header).
 */
export function Choice({ label, options, value, onChange, error, testIDPrefix, hideLabel }: {
  label: string; options: { value: string; label: string }[]; value: string | null; onChange: (v: string) => void; error?: string | null; testIDPrefix?: string;
  hideLabel?: boolean;
}) {
  const t = useTheme();
  const anchor = useErrorAnchor(label, !!error);
  return (
    <View ref={anchor} collapsable={false} testID={testIDPrefix} style={{ gap: spacing.xs }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {label && !hideLabel ? <Text style={{ fontSize: font.sm, fontWeight: '700', color: t.text }}>{label}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={o.value}
              testID={testIDPrefix ? `${testIDPrefix}-${o.value}` : undefined}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={o.label}
              onPress={() => onChange(o.value)}
              style={{
                minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: radius.pill,
                borderWidth: 1.5, borderColor: selected ? t.primary : t.border, backgroundColor: selected ? t.primary : t.surface,
              }}
            >
              <Text style={{ color: selected ? t.onPrimary : t.text, fontWeight: selected ? '700' : '500' }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );
}

/** Initials avatar (no network image needed; works offline). `tone="hero"` for use on the dark brand colour. */
export function Avatar({ name, size = 56, tone = 'tint' }: { name?: string | null; size?: number; tone?: 'tint' | 'hero' | 'solid' }) {
  const t = useTheme();
  const initials = (name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  const [bg, fg] = { tint: [t.primaryBg, t.primaryText], hero: ['#FFFFFF', t.hero], solid: [t.hero, t.onHero] }[tone];
  return (
    <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      {/* Decorative initials inside a fixed-size circle (hidden from screen readers): no Dynamic Type, or they overflow. */}
      {initials ? <Text allowFontScaling={false} style={{ color: fg, fontWeight: '800', fontSize: size * 0.36 }}>{initials}</Text> : <Icon name="person" size={size * 0.5} color={fg} />}
    </View>
  );
}

/** Settings-style row: tinted icon chip, title, optional value, chevron when tappable. */
export function ListRow({ icon, title, value, onPress, testID, tone = 'default', right }: {
  icon: IconName; title: string; value?: string | null; onPress?: () => void; testID?: string; tone?: 'default' | 'danger'; right?: ReactNode;
}) {
  const t = useTheme();
  const color = tone === 'danger' ? t.danger : t.text;
  const content = (
    <>
      <IconChip name={icon} size={40} tone={tone === 'danger' ? 'danger' : 'primary'} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color, fontSize: font.md, fontWeight: '700' }}>{title}</Text>
        {value ? <Text style={{ color: t.textMuted, fontSize: font.sm }}>{value}</Text> : null}
      </View>
      {right ?? (onPress ? <Icon name="chevronRight" size={16} color={t.textMuted} /> : null)}
    </>
  );
  const rowStyle = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing.md, minHeight: TOUCH_MIN + 8 };
  if (!onPress) return <View testID={testID} style={rowStyle}>{content}</View>;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={value ? `${title}, ${value}` : title} onPress={onPress} style={({ pressed }) => [rowStyle, { opacity: pressed ? 0.7 : 1 }]}>
      {content}
    </Pressable>
  );
}

/** Hairline divider between rows inside a card. */
export function Divider() {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginLeft: 52 }} />;
}

export function Row({ children, style, testID }: { children: ReactNode; style?: ViewStyle; testID?: string }) {
  return <View testID={testID} style={[{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  button: { minHeight: 52, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  input: { minHeight: 54, borderWidth: 1.5, borderRadius: radius.md, paddingHorizontal: spacing.lg, fontSize: font.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl, minHeight: 200 },
});

/**
 * Sticky call-to-action bar (dark brand colour): icon, two-line text and a round white arrow button.
 * Place it in <Screen footer={...}/> so it stays reachable above the keyboard and the home indicator.
 */
/** Text scale (system setting) from which wide controls give their words more room (simulator round 6 L5). */
export const LARGE_TEXT_SCALE = 1.4;
export function CtaBar({ icon, title, subtitle, onPress, testID, loading, disabled, accessibilityHint }: {
  icon: IconName; title: string; subtitle?: string | null; onPress: () => void; testID?: string; loading?: boolean; disabled?: boolean; accessibilityHint?: string;
}) {
  const t = useTheme();
  const inactive = disabled || loading;
  // Simulator round 6 L5: at the largest text sizes the title gets the room of the icon and a third line.
  const large = useWindowDimensions().fontScale >= LARGE_TEXT_SCALE;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: t.hero, borderRadius: radius.xl,
        paddingVertical: spacing.sm + 2, paddingLeft: spacing.md, paddingRight: spacing.sm + 2, minHeight: 68, opacity: inactive ? 0.6 : pressed ? 0.9 : 1,
      })}
    >
      {large ? null : <IconChip name={icon} tone="hero" size={44} />}
      <View style={{ flex: 1, gap: 2 }}>
        {/* Simulator round 5 L7: two lines, so "New claim" / "Apply for leave" are whole at the largest text. */}
        <Text testID={testID ? `${testID}-title` : undefined} numberOfLines={large ? 4 : 2} style={{ color: t.onHero, fontSize: font.md, fontWeight: '800' }}>{title}</Text>
        {subtitle ? <Text numberOfLines={1} style={{ color: t.onHeroMuted, fontSize: font.sm }}>{subtitle}</Text> : null}
      </View>
      {loading ? (
        <View style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={t.onHero} />
        </View>
      ) : (
        <ArrowCircle icon="arrowRight" />
      )}
    </Pressable>
  );
}

/** Feature chip for detail screens: tinted icon, small caption, bold value (4 in a row). */
export function FeatureChip({ icon, caption, value, testID, lines = 1 }: { icon: IconName; caption: string; value: string; testID?: string; lines?: number }) {
  const t = useTheme();
  // Simulator round 7 (4): at a large text size a tile takes half the row (its row wraps: two by two) and its caption
  // may take two lines — words stay whole, titles are not cut
  const large = useWindowDimensions().fontScale >= LARGE_TEXT_SCALE;
  return (
    <View testID={testID} accessible accessibilityLabel={`${caption}: ${value}`} style={{ flex: 1, ...(large ? { flexBasis: '45%', minWidth: '45%' } : {}), alignItems: 'center', gap: spacing.xs, backgroundColor: t.surface, borderRadius: radius.lg, paddingVertical: spacing.md, paddingHorizontal: 4, ...shadow(t) }}>
      <IconChip name={icon} size={36} />
      <Text testID={testID ? `${testID}-caption` : undefined} numberOfLines={large ? 2 : 1} style={{ color: t.textMuted, fontSize: 11, fontWeight: '600', textAlign: 'center' }}>{caption}</Text>
      {/* Simulator round 6 L7: a long value (a refused state) wraps at its normal size instead of shrinking unreadably. */}
      {lines > 1 ? (
        <Text testID={testID ? `${testID}-value` : undefined} numberOfLines={lines} style={{ color: t.text, fontSize: font.sm, fontWeight: '800', maxWidth: '100%', textAlign: 'center' }}>{value}</Text>
      ) : (
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ color: t.text, fontSize: font.sm, fontWeight: '800', maxWidth: '100%' }}>{value}</Text>
      )}
    </View>
  );
}
