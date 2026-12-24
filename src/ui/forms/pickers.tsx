/**
 * JS-only date and time pickers for form fields (UI review MM2). No native module: the dev-client build has no
 * native date picker, and adding one needs a new build (native picker: Phase 10, docs/GAPS.md). The typed field
 * stays available as a fallback in the renderer.
 * - Month and weekday names and digits come from Intl with the app's locale tags (LOCALE_TAG: en-IN / hi-IN / mr-IN),
 *   the same formatting the rest of the app uses (Marathi shows Devanagari digits).
 * - Calendar dates are handled in UTC so a time-zone offset never moves a day.
 * - Large text: no fixed heights (minHeight only), the grid cells share the row width, labels wrap.
 * - Screen readers: each day reads its full date ("Wednesday, 16 December 2026, today"); hours and minutes are radios.
 */
import { outsideYears, yearRange } from '../../core/forms/yearRange';
import { useState, type ReactNode } from 'react';
import { useSheetStatusBar } from '../statusBar';
import { sheetBottomPadding, useKeyboardHeight } from '../keyboard';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { CoverInModal } from '../contentCover';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatClock, formatDayWithYear, getOrgFormat, isSupported, LOCALE_TAG } from '../../i18n';
import { Button } from '../components';
import { Icon } from '../icons';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../theme';
import { latinDigits } from '../../core/digits';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;
const pad = (n: number) => String(n).padStart(2, '0');
const tagOf = (lang: string) => LOCALE_TAG[isSupported(lang) ? lang : 'en'];

export type YMD = { y: number; m: number; d: number };

/** "2026-12-16" → { y: 2026, m: 12, d: 16 }; anything else (incl. 2026-02-30) → null. */
export function parseDateValue(v: unknown): YMD | null {
  if (typeof v !== 'string') return null;
  const r = DATE_RE.exec(v);
  if (!r) return null;
  const [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? { y, m, d } : null;
}

/** "09:30" → { h: 9, min: 30 }; anything else → null. */
export function parseTimeValue(v: unknown): { h: number; min: number } | null {
  if (typeof v !== 'string') return null;
  const r = TIME_RE.exec(v);
  if (!r) return null;
  const [h, min] = [Number(r[1]), Number(r[2])];
  return h < 24 && min < 60 ? { h, min } : null;
}

export const dateValue = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export const timeValue = (h: number, min: number) => `${pad(h)}:${pad(min)}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

/** Number in the user's digits (Marathi: Devanagari), no grouping. */
export function localDigits(n: number, lang: string, minDigits = 1): string {
  try {
    return latinDigits(n.toLocaleString(tagOf(lang), { minimumIntegerDigits: minDigits, useGrouping: false }));
  } catch {
    return String(n).padStart(minDigits, '0');
  }
}

function fmt(date: Date, lang: string, opts: Intl.DateTimeFormatOptions): string {
  try {
    return latinDigits(date.toLocaleDateString(tagOf(lang), { ...opts, timeZone: 'UTC' }));
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Field display: "Wed, 16 Dec 2026" in the user's language, ordered by the organization's date format; an unparseable value is shown as typed. */
export function formatDateValue(v: unknown, lang: string): string {
  const p = parseDateValue(v);
  if (!p) return v == null ? '' : String(v);
  return formatDayWithYear(dateValue(p.y, p.m, p.d), lang);
}

/** Field display: "09:30" (or "09:30 am" when the organization uses a 12-hour clock) in the user's digits; an unparseable value is shown as typed. */
export function formatTimeValue(v: unknown, lang: string): string {
  const p = parseTimeValue(v);
  if (!p) return v == null ? '' : String(v);
  if (getOrgFormat().hour12) return formatClock(timeValue(p.h, p.min), lang);
  return `${localDigits(p.h, lang, 2)}:${localDigits(p.min, lang, 2)}`;
}

/**
 * Days of a month as weeks starting on `weekStart` (ISO 1 = Monday … 7 = Sunday; simulator low: the organization's
 * week, not always Sunday); null = blank cell.
 */
export function monthWeeks(y: number, m: number, weekStart = 7): (number | null)[][] {
  const first = (utc(y, m, 1).getUTCDay() - (weekStart % 7) + 7) % 7;
  const days = utc(y, m + 1, 0).getUTCDate();
  const cells: (number | null)[] = [...Array<null>(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  return chunk(cells, 7);
}

function chunk<T>(a: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

/** Weekday names from `weekStart` (Sunday 13 Dec 2026 is ISO 7) in the user's language. */
function weekdayNames(lang: string, style: 'short' | 'long', weekStart = 7): string[] {
  return Array.from({ length: 7 }, (_, i) => fmt(utc(2026, 12, 13 + (weekStart % 7) + i), lang, { weekday: style }));
}

export function Sheet({ visible, title, onClose, testID, children, footer, closeLabel, scrollEnabled = true }: {
  visible: boolean; title: string; onClose: () => void; testID: string; children: ReactNode; footer: ReactNode;
  /** Text of the dismiss button (default "Cancel"); e.g. "Close" when the sheet itself is about cancelling something. */
  closeLabel?: string;
  /** Simulator H6: false for a drawing surface (signature) — the sheet must not take vertical strokes as scrolls. */
  scrollEnabled?: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // Simulator M13: the title clears the status bar / Dynamic Island, the footer the home indicator.
  const insets = useSafeAreaInsets();
  // Android report 1 K1 / simulator report 1 F4: the keyboard (the task comment sheet did not move) — both platforms
  const keyboard = useKeyboardHeight();
  // K4: on Android the Modal shows once the status-bar colour is set
  const shown = useSheetStatusBar(visible, t.isDark);
  return (
    <Modal visible={shown} animationType="slide" onRequestClose={onClose} transparent={false}>
      <View testID={testID} style={{ flex: 1, backgroundColor: t.bg, paddingTop: Math.max(insets.top + spacing.sm, spacing.xxl), paddingBottom: sheetBottomPadding(insets.bottom, keyboard) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg }}>
          <Text accessibilityRole="header" style={{ flex: 1, fontSize: font.lg, fontWeight: '800', color: t.text }}>{title}</Text>
          <Button testID={`${testID}-cancel`} variant="ghost" title={closeLabel ?? tr('common.cancel')} onPress={onClose} />
        </View>
        <ScrollView testID={`${testID}-scroll`} scrollEnabled={scrollEnabled} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>{children}</ScrollView>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, padding: spacing.lg, borderTopWidth: 1, borderTopColor: t.border }}>{footer}</View>
      </View>
      <CoverInModal />
    </Modal>
  );
}

const footerButton = { flexGrow: 1, flexBasis: 120 } as const;

export type DatePickerProps = {
  visible: boolean; title: string; value: unknown; today: string; lang: string; min?: unknown; max?: unknown;
  clearable: boolean; onPick: (v: string | null) => void; onClose: () => void; testID: string;
};

/** Month calendar. Picking a day closes the sheet; Today and Clear in the footer. Days outside min/max are disabled. */
export function DatePickerSheet(props: DatePickerProps) {
  const { t: tr } = useTranslation();
  // Phase 11: never a day outside the years the server takes (forms/yearRange), whatever the field's own bounds
  const p = { ...props, ...yearBounds(props.min, props.max) };
  return (
    <Sheet
      visible={p.visible}
      title={p.title}
      onClose={p.onClose}
      testID={p.testID}
      footer={
        <>
          <Button testID={`${p.testID}-today`} variant="secondary" icon="calendar" title={tr('forms.today')} style={footerButton} disabled={!inRange(p.today, p.min, p.max)} onPress={() => p.onPick(p.today)} />
          {p.clearable && parseDateValue(p.value) ? <Button testID={`${p.testID}-clear`} variant="ghost" title={tr('forms.picker.clear')} style={footerButton} onPress={() => p.onPick(null)} /> : null}
        </>
      }
    >
      {p.visible ? <Calendar {...p} /> : null}
    </Sheet>
  );
}

function yearBounds(min: unknown, max: unknown): { min: string; max: string } {
  const r = yearRange();
  const lo = `${String(r.minYear).padStart(4, '0')}-01-01`;
  const hi = `${String(r.maxYear).padStart(4, '0')}-12-31`;
  return { min: parseDateValue(min) && (min as string) > lo ? (min as string) : lo, max: parseDateValue(max) && (max as string) < hi ? (max as string) : hi };
}

function inRange(v: string, min: unknown, max: unknown): boolean {
  if (parseDateValue(min) && v < (min as string)) return false;
  if (parseDateValue(max) && v > (max as string)) return false;
  return true;
}

function Calendar(p: DatePickerProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // a stored value outside the years opens on today's month (it stays shown on the field)
  const start = (outsideYears(p.value) ? null : parseDateValue(p.value)) ?? parseDateValue(p.today) ?? { y: 2026, m: 1, d: 1 };
  const [view, setView] = useState({ y: start.y, m: start.m });
  const move = (delta: number) => setView((v) => {
    const n = v.m - 1 + delta;
    return { y: v.y + Math.floor(n / 12), m: ((n % 12) + 12) % 12 + 1 };
  });
  const weekStart = getOrgFormat().weekStart;
  const short = weekdayNames(p.lang, 'short', weekStart);
  const monthTitle = fmt(utc(view.y, view.m, 1), p.lang, { month: 'long', year: 'numeric' });
  const selected = typeof p.value === 'string' ? p.value : null;
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <NavButton testID={`${p.testID}-prev`} icon="back" label={tr('forms.picker.prevMonth')} onPress={() => move(-1)} />
        <Text testID={`${p.testID}-month`} accessibilityRole="header" accessibilityLiveRegion="polite" style={{ flex: 1, textAlign: 'center', fontSize: font.md, fontWeight: '800', color: t.text }}>
          {monthTitle}
        </Text>
        <NavButton testID={`${p.testID}-next`} icon="chevronRight" label={tr('forms.picker.nextMonth')} onPress={() => move(1)} />
      </View>
      {/* Weekday initials are visual only: every day cell reads its full date. */}
      <View style={{ flexDirection: 'row' }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {short.map((w, i) => (
          <Text key={i} maxFontSizeMultiplier={1.6} style={{ flex: 1, textAlign: 'center', fontSize: font.xs, fontWeight: '700', color: t.textMuted }}>{w}</Text>
        ))}
      </View>
      {monthWeeks(view.y, view.m, weekStart).map((week, wi) => (
        <View key={wi} style={{ flexDirection: 'row' }}>
          {week.map((d, di) => {
            if (d === null) return <View key={di} style={{ flex: 1, minHeight: TOUCH_MIN }} />;
            const v = dateValue(view.y, view.m, d);
            const on = v === selected;
            const isToday = v === p.today;
            const enabled = inRange(v, p.min, p.max);
            const full = fmt(utc(view.y, view.m, d), p.lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
            return (
              <Pressable
                key={di}
                testID={`${p.testID}-day-${v}`}
                accessibilityRole="button"
                accessibilityLabel={isToday ? tr('forms.picker.todayMark', { date: full }) : full}
                accessibilityState={{ selected: on, disabled: !enabled }}
                disabled={!enabled}
                onPress={() => p.onPick(v)}
                style={{ flex: 1, minHeight: TOUCH_MIN, padding: 2, alignItems: 'center', justifyContent: 'center' }}
              >
                <View
                  style={{
                    minWidth: 40, minHeight: 40, paddingHorizontal: 4, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: on ? t.primary : 'transparent', borderWidth: isToday && !on ? 1.5 : 0, borderColor: t.primary,
                  }}
                >
                  <Text maxFontSizeMultiplier={1.8} style={{ fontSize: font.md, fontWeight: on || isToday ? '800' : '500', color: on ? t.onPrimary : enabled ? t.text : t.textMuted, opacity: enabled ? 1 : 0.5 }}>
                    {localDigits(d, p.lang)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function NavButton({ testID, icon, label, onPress }: { testID: string; icon: 'back' | 'chevronRight'; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, borderRadius: TOUCH_MIN / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: t.surface, borderWidth: 1, borderColor: t.border }}
    >
      <Icon name={icon} size={20} color={t.text} />
    </Pressable>
  );
}

export type TimePickerProps = {
  visible: boolean; title: string; value: unknown; now: () => string; lang: string; clearable: boolean;
  onPick: (v: string | null) => void; onClose: () => void; testID: string;
};

/** Hour (00–23) and minute (5-minute steps, plus the current minute) radios; Set confirms. */
export function TimePickerSheet(p: TimePickerProps) {
  return p.visible ? <TimeBody {...p} /> : <Sheet visible={false} title={p.title} onClose={p.onClose} testID={p.testID} footer={null}>{null}</Sheet>;
}

function TimeBody(p: TimePickerProps) {
  const { t: tr } = useTranslation();
  const start = parseTimeValue(p.value) ?? parseTimeValue(p.now()) ?? { h: 9, min: 0 };
  const [h, setH] = useState(start.h);
  const [min, setMin] = useState(start.min);
  const minutes = [...new Set([...Array.from({ length: 12 }, (_, i) => i * 5), start.min])].sort((a, b) => a - b);
  return (
    <Sheet
      visible
      title={p.title}
      onClose={p.onClose}
      testID={p.testID}
      footer={
        <>
          {p.clearable && parseTimeValue(p.value) ? <Button testID={`${p.testID}-clear`} variant="ghost" title={tr('forms.picker.clear')} style={footerButton} onPress={() => p.onPick(null)} /> : null}
          <Button testID={`${p.testID}-set`} icon="check" title={`${tr('forms.picker.set')} ${localDigits(h, p.lang, 2)}:${localDigits(min, p.lang, 2)}`} style={footerButton} onPress={() => p.onPick(timeValue(h, min))} />
        </>
      }
    >
      <RadioGrid testID={`${p.testID}-hour`} title={tr('forms.picker.hours')} values={Array.from({ length: 24 }, (_, i) => i)} value={h} lang={p.lang} a11y={(v) => tr('forms.picker.hourN', { value: localDigits(v, p.lang, 2) })} onChange={setH} />
      <RadioGrid testID={`${p.testID}-minute`} title={tr('forms.picker.minutes')} values={minutes} value={min} lang={p.lang} a11y={(v) => tr('forms.picker.minuteN', { value: localDigits(v, p.lang, 2) })} onChange={setMin} />
    </Sheet>
  );
}

function RadioGrid({ testID, title, values, value, lang, a11y, onChange }: {
  testID: string; title: string; values: number[]; value: number; lang: string; a11y: (v: number) => string; onChange: (v: number) => void;
}) {
  const t = useTheme();
  return (
    <View style={{ gap: spacing.sm }}>
      <Text style={{ fontSize: font.sm, fontWeight: '700', color: t.text }}>{title}</Text>
      <View testID={testID} accessibilityRole="radiogroup" accessibilityLabel={title} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {values.map((v) => {
          const on = v === value;
          return (
            <Pressable
              key={v}
              testID={`${testID}-${v}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={a11y(v)}
              onPress={() => onChange(v)}
              style={{
                minWidth: 56, minHeight: TOUCH_MIN, flexGrow: 1, flexBasis: 56, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md,
                borderWidth: 1.5, borderColor: on ? t.primary : t.border, backgroundColor: on ? t.primary : t.surface,
              }}
            >
              <Text style={{ fontSize: font.md, fontWeight: on ? '800' : '500', color: on ? t.onPrimary : t.text }}>{localDigits(v, lang, 2)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
