/**
 * PHASE10 §4 — shared pieces of the manager screens: the nav gate (module + permission + "has a team"), the
 * idempotency key of one online decision, 60-second refresh while the screen is open (D-10), status pills,
 * a date button and the person picker (people in my scope, from team live).
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday, uuid } from '../core/app';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { formatDate, formatTime } from '../i18n';
import type { ModuleKey } from '../core/modules';
import type { TeamPerson } from '../core/team/reads';
import { isCode } from '../core/codes';
import { MASTER_LIST } from '../core/masterLists';
import { useMasters } from './customers';
import { DatePickerSheet, formatDateValue, Sheet } from './forms/pickers';
import { Body, Button, Empty, Loading, Pill, TextField } from './components';
import { ListCutNotice, useCachedRead } from './fieldwork';
import { goHome, ModuleGate } from './moduleGate';
import { APP_SCREENS, isNavScreenAllowed } from './navItems';
import { AllowedGate } from './permissionGate';
import { useErrorAnchor } from './firstError';
import { font, radius, spacing, TOUCH_MIN, useTheme } from './theme';
import { useFrontInterval } from './useFrontInterval';

/** Gate of a manager screen = its navigation entry (module, any-of permissions, bootstrap team.hasTeam). */
export function TeamGate({ navKey, children }: { navKey: string; children: ReactNode }) {
  const { t } = useTranslation();
  const allowed = useApp((s) => isNavScreenAllowed(navKey, s.bootstrap));
  const entry = APP_SCREENS[navKey]!;
  const body = (
    <AllowedGate allowed={allowed} title={t(entry.labelKey)}>
      {children}
    </AllowedGate>
  );
  return entry.module ? <ModuleGate module={entry.module as ModuleKey}>{body}</ModuleGate> : body;
}

export const goBackOr = (fallback: () => void = goHome) => (router.canGoBack() ? router.back() : fallback());

/** Idempotency key of the decision being made: kept across retries of the same decision, renewed after success. */
/**
 * One idempotency key per attempt. `keyFor(payload)` (review LOW 8): the same body keeps its key (a retry after a lost
 * answer is safe), a changed body gets a new one — an edited resend is never refused as CONFLICT for reusing a key.
 */
export function useOpKey(): [string, () => void, (payload: unknown) => string] {
  const [key, setKey] = useState(() => uuid());
  const sent = useRef<{ body: string; key: string } | null>(null);
  const renew = useCallback(() => {
    sent.current = null;
    setKey(uuid());
  }, []);
  const keyFor = useCallback(
    (payload: unknown) => {
      const body = JSON.stringify(payload);
      if (!sent.current) sent.current = { body, key };
      else if (sent.current.body !== body) sent.current = { body, key: uuid() };
      return sent.current.key;
    },
    [key],
  );
  return [key, renew, keyFor];
}

/** D-10: refresh every `ms` while the screen is open and the phone is online (no WebSocket on the phone). */
export function usePolling(reload: () => unknown, ms = 60_000) {
  const online = useApp((s) => s.online);
  useFrontInterval(reload, ms, online);
}

const ATT_TONE = { NOT_CHECKED_IN: 'neutral', CHECKED_IN: 'success', ON_BREAK: 'warning', CHECKED_OUT: 'info' } as const;
export function AttendancePill({ state, testID }: { state: string; testID?: string }) {
  const { t } = useTranslation();
  return <Pill testID={testID} icon="attendance" label={t(`team.att.${state}`, { defaultValue: t('common.unknownCode') })} tone={ATT_TONE[state as keyof typeof ATT_TONE] ?? 'neutral'} />;
}
const TRACK_TONE = { LIVE: 'success', STALE: 'warning', OFFLINE: 'danger', GPS_OFF: 'danger', NOT_TRACKING: 'neutral' } as const;
/**
 * Simulator round 5 (yesterday after midnight): "Last seen 18:57" / "Fake location" of a position from an earlier
 * organization day say that day ("Last seen 23/12/2026, 18:57"), never only a time that reads as today.
 */
export function useSeenText() {
  const { t, i18n } = useTranslation();
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const today = useOrgToday();
  const earlier = (iso: string | null | undefined) => !!iso && !Number.isNaN(Date.parse(iso)) && orgDayOf(zone, new Date(iso)) < today;
  return {
    lastSeen: (iso: string) =>
      earlier(iso) ? t('team.lastSeenOn', { date: formatDate(orgDayOf(zone, new Date(iso)), i18n.language), time: formatTime(iso, i18n.language) }) : t('team.lastSeen', { time: formatTime(iso, i18n.language) }),
    mock: (iso: string | null | undefined) => (earlier(iso) ? t('team.mockLocationOn', { date: formatDate(orgDayOf(zone, new Date(iso!)), i18n.language) }) : t('team.mockLocation')),
  };
}

export function TrackingPill({ status, testID }: { status: string; testID?: string }) {
  const { t } = useTranslation();
  return <Pill testID={testID} icon="location" label={t(`team.track.${status}`, { defaultValue: t('common.unknownCode') })} tone={TRACK_TONE[status as keyof typeof TRACK_TONE] ?? 'neutral'} />;
}

/**
 * A reason of an exception / replanning event: the organization's reason label, else the phone's word for a system
 * reason (LEAVE, NO_CHECK_IN …), else free text as written. An unknown code is never shown raw.
 */
export function useReasonLabel(): (reason: string) => string {
  const { t, i18n } = useTranslation();
  const masters = useMasters(REASON_LISTS);
  return (reason) => {
    const org = masters.labelOf(MASTER_LIST.missedReason, reason);
    if (org && org !== reason) return org;
    if (i18n.exists(`teamExceptions.reasonCode.${reason}`)) return t(`teamExceptions.reasonCode.${reason}`);
    return isCode(reason) ? t('teamExceptions.reasonCode.OTHER') : reason;
  };
}
const REASON_LISTS = [MASTER_LIST.missedReason];

/** A labelled field that opens the month calendar. */
export function DateButton({ label, value, onChange, today, min, max, testID, error }: {
  label: string; value: string | null; onChange: (v: string | null) => void; today: string; min?: string; max?: string; testID: string; error?: string | null;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useErrorAnchor(label, !!error);
  return (
    <View ref={anchor} collapsable={false} style={{ gap: spacing.xs }}>
      <Text style={{ color: theme.text, fontWeight: '600', fontSize: font.sm }}>{label}</Text>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value ? formatDateValue(value, i18n.language) : t('team.pickDate')}`}
        onPress={() => setOpen(true)}
        style={{ minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.md, borderWidth: 1, borderRadius: radius.md, borderColor: error ? theme.danger : theme.border, backgroundColor: theme.surface }}
      >
        <Text style={{ color: value ? theme.text : theme.textMuted }}>{value ? formatDateValue(value, i18n.language) : t('team.pickDate')}</Text>
      </Pressable>
      {error ? <Text testID={`${testID}-error`} style={{ color: theme.danger, fontSize: font.sm }}>{error}</Text> : null}
      <DatePickerSheet
        visible={open} title={label} value={value} today={today} lang={i18n.language} min={min} max={max} clearable={false} testID={`${testID}-sheet`}
        onClose={() => setOpen(false)}
        onPick={(v) => {
          onChange(v);
          setOpen(false);
        }}
      />
    </View>
  );
}

/** People in my scope (team live), except `exclude`. Online read; the last good copy offline. */
export function PersonPicker({ visible, title, exclude, onPick, onClose, testID }: {
  visible: boolean; title: string; exclude?: readonly string[]; onPick: (p: TeamPerson) => void; onClose: () => void; testID: string;
}) {
  const { t } = useTranslation();
  const view = useCachedRead(() => actions.teamLive(), [visible]);
  // Review M16: the whole tree (every level, every page) with a search by name or employee code.
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const people = (view.data?.people ?? [])
    .filter((p) => !exclude?.includes(p.userId))
    .filter((p) => !needle || p.name.toLowerCase().includes(needle) || (p.employeeCode ?? '').toLowerCase().includes(needle));
  return (
    <Sheet visible={visible} title={title} onClose={onClose} testID={testID} footer={null}>
      <TextField testID={`${testID}-search`} label={t('team.searchPeople')} value={q} onChangeText={setQ} />
      <ListCutNotice testID={`${testID}-cut`} list={view.data} />
      {view.loading && !view.data ? (
        <Loading variant="list" count={3} />
      ) : !people.length ? (
        <Empty icon="team" message={t('team.noPeople')} />
      ) : (
        people.map((p) => (
          <Button key={p.userId} testID={`${testID}-${p.userId}`} variant="secondary" icon="person" title={p.employeeCode ? `${p.name} · ${p.employeeCode}` : p.name} onPress={() => onPick(p)} />
        ))
      )}
      {view.error && !view.data ? <Body muted>{t('team.peopleOffline')}</Body> : null}
    </Sheet>
  );
}
