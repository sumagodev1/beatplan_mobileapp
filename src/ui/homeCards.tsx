/**
 * PHASE10 (audit P10-S2) — Home cards beyond the visit of the day: my due tasks, my pending claims, my leave balance and,
 * for a manager, the team now and the requests waiting for a decision. Local stores first: tasks, claims and approvals
 * come from the encrypted database, leave and team from the last good copy (`cachedRead`), so every card also works
 * offline. Which cards show is decided in `navItems.visibleHomeCards` (module + permission + team).
 *
 * One tappable card = one touch target; its label carries title and figures. Loading, empty, "as of" / offline and
 * error (with its own Retry) are states of the card, never of the whole Home screen.
 */
import { countsOf, visitCountsText } from './visitCounts';
import { memo, useCallback, useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { router, useFocusEffect, type Href } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday } from '../core/app';
import { isPending } from '../core/approvals';
import { expenseClaimSchema, parseWith, taskRecordSchema } from '../core/fieldwork/contract';
import { taskBucket } from '../core/fieldwork/views';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { label as labelOf } from '../core/workflow/workflow';
import { formatCount, formatDateTime, formatDecimal, formatMoney } from '../i18n';
import { Body, Button, Card, IconChip, Pill, Row } from './components';
import { useCachedRead } from './fieldwork';
import { useErrorText, useLocalQuery } from './hooks';
import { Icon, type IconName } from './icons';
import type { HomeCardKey } from './navItems';
import { font, spacing, useTheme } from './theme';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'primary';
type Figure = { key: string; label: string; value: string; tone?: Tone };

/** Balances shown on the card; the rest is one tap away on the leave screen. */
const MAX_BALANCES = 3;
/** A Home that comes back into view asks the server again at most this often. */
const REFRESH_AFTER_MS = 60_000;

function HomeCard({ testID, icon, tone = 'primary', title, loading, error, onRetry, empty, figures, note, href }: {
  testID: string;
  icon: IconName;
  tone?: 'primary' | 'warning' | 'danger';
  title: string;
  loading: boolean;
  /** Set only when there is nothing to show instead. */
  error: string | null;
  onRetry: () => void;
  /** Shown when there are no figures. */
  empty: string;
  figures: Figure[];
  /** "Shown as of …" / offline line. */
  note?: string | null;
  href: Href;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const caption = loading ? t('common.loading') : figures.length ? null : empty;
  const head = (right: ReactNode) => (
    <Row style={{ gap: spacing.md }}>
      <IconChip name={icon} tone={tone} />
      <View style={{ flex: 1, gap: 2 }}>
        <Body style={{ fontWeight: '700' }}>{title}</Body>
        {error ? <Body testID={`${testID}-error`} style={{ fontSize: font.sm }}>{error}</Body> : null}
        {!error && caption ? <Body muted testID={`${testID}-caption`} style={{ fontSize: font.sm }}>{caption}</Body> : null}
      </View>
      {right}
    </Row>
  );
  // The failed card is not pressable itself: Retry is its only button (no nested touch targets).
  if (error) {
    return (
      <Card testID={testID}>
        {head(null)}
        <Button testID={`${testID}-retry`} variant="secondary" title={t('common.retry')} onPress={onRetry} />
      </Card>
    );
  }
  const spoken = [title, caption, ...figures.map((f) => `${f.label} ${f.value}`), note].filter(Boolean).join(', ');
  return (
    <Card testID={testID} onPress={() => router.navigate(href)} accessibilityLabel={spoken}>
      {head(<Icon name="chevronRight" size={16} color={theme.textMuted} />)}
      {figures.map((f) => (
        <View key={f.key} testID={`${testID}-${f.key}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Text style={{ flex: 1, color: theme.text, fontSize: font.sm }}>{f.label}</Text>
          <Pill tone={f.tone ?? 'neutral'} label={f.value} />
        </View>
      ))}
      {note ? <Body muted testID={`${testID}-note`} style={{ fontSize: font.sm }}>{note}</Body> : null}
    </Card>
  );
}

/** The Home tab stays mounted: refresh when it comes back into view, but not on every tab switch. */
function useRefreshOnFocus(reload: () => unknown) {
  const last = useRef(0);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
    if (!last.current) last.current = Date.now();
  });
  useFocusEffect(
    useCallback(() => {
      // The first focus is the mount, which loads on its own.
      if (!last.current || Date.now() - last.current < REFRESH_AFTER_MS) return;
      last.current = Date.now();
      void reloadRef.current();
    }, []),
  );
}

/** "Shown as of …" for a kept copy (offline or a failed refresh); null while it is fresh. */
function useAsOf() {
  const { t, i18n } = useTranslation();
  const online = useApp((s) => s.online);
  return (fetchedAt: number | null, error: unknown) => (fetchedAt && (!online || error) ? t('field.asOf', { time: formatDateTime(fetchedAt, i18n.language) }) : null);
}

// Review 2 no. 14: cards take no props and are memoized, so a Home render does not redo them; records are read and
// counted once per change of the local data, without the sync state (the cards do not show it).
const TasksCard = memo(function TasksCard() {
  const { t, i18n } = useTranslation();
  const today = useOrgToday();
  const zone = useApp((s) => orgTimeZone(s.bootstrap));
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const count = { overdue: 0, today: 0 };
    for (const row of await repos.fieldRecords.list('task')) {
      const task = parseWith(taskRecordSchema, row.record);
      const bucket = task ? taskBucket(task, today, (iso) => orgDayOf(zone, new Date(iso))) : null;
      if (bucket === 'overdue' || bucket === 'today') count[bucket] += 1;
    }
    return count;
  }, [today, zone]);
  const n = data ?? { overdue: 0, today: 0 };
  const figures: Figure[] = [
    ...(n.overdue ? [{ key: 'overdue', label: t('tasks.bucket.overdue'), value: formatCount(n.overdue, i18n.language), tone: 'danger' as const }] : []),
    ...(n.today ? [{ key: 'today', label: t('tasks.bucket.today'), value: formatCount(n.today, i18n.language), tone: 'warning' as const }] : []),
  ];
  return (
    <HomeCard
      testID="home-tasks" icon="task" tone={n.overdue ? 'danger' : 'primary'} title={t('fieldScreens.home.tasks')}
      loading={loading && !data} error={error && !data ? t('common.loadFailed') : null} onRetry={reload}
      empty={t('fieldScreens.home.tasksNone')} figures={figures} href="/(app)/tasks"
    />
  );
});

const ClaimsCard = memo(function ClaimsCard() {
  const { t, i18n } = useTranslation();
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const byCurrency = new Map<string, number>();
    let count = 0;
    for (const row of await repos.fieldRecords.list('expense_claim')) {
      const c = parseWith(expenseClaimSchema, row.record);
      // Pending = its workflow state is not a closed one (categories are the platform's; the states are tenant data).
      if (!c || c.statusCategory === 'DONE' || c.statusCategory === 'CANCELLED') continue;
      count += 1;
      byCurrency.set(c.currency ?? '', (byCurrency.get(c.currency ?? '') ?? 0) + c.totalAmount);
    }
    return { count, sums: [...byCurrency] };
  }, []);
  const figures: Figure[] = data?.count
    ? [
        { key: 'count', label: t('fieldScreens.home.claimsOpen'), value: formatCount(data.count, i18n.language), tone: 'info' },
        ...data.sums.map(([cur, sum]) => ({ key: `sum-${cur || 'none'}`, label: t('fieldScreens.home.claimsAmount'), value: formatMoney(sum, cur || null, i18n.language) })),
      ]
    : [];
  return (
    <HomeCard
      testID="home-claims" icon="receipt" title={t('fieldScreens.home.claims')}
      loading={loading && !data} error={error && !data ? t('common.loadFailed') : null} onRetry={reload}
      empty={t('fieldScreens.home.claimsNone')} figures={figures} href="/(app)/expenses"
    />
  );
});

const LeaveCard = memo(function LeaveCard() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const asOf = useAsOf();
  const view = useCachedRead(() => actions.myLeave(), []);
  useRefreshOnFocus(view.reload);
  const figures = (view.data?.balances ?? []).slice(0, MAX_BALANCES).map((b) => ({
    key: b.typeCode,
    label: labelOf(b.typeLabels ?? view.data?.types.find((x) => x.code === b.typeCode)?.labels, i18n.language, t('leave.title')),
    value: formatDecimal(b.available, i18n.language),
    tone: b.available <= 0 ? ('warning' as const) : ('primary' as const),
  }));
  return (
    <HomeCard
      testID="home-leave" icon="leave" title={t('fieldScreens.home.leave')}
      loading={view.loading && !view.data}
      error={!view.data && online && view.error ? errorText(view.error) : null}
      onRetry={() => void view.reload()}
      empty={view.data ? t('leave.noBalances') : t('leave.balancesOffline')}
      figures={figures} note={asOf(view.fetchedAt, view.error)} href="/(app)/leave"
    />
  );
});

const TeamCard = memo(function TeamCard() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const teamVersion = useApp((s) => s.teamVersion);
  const authz = useApp((s) => s.bootstrap?.authzVersion ?? 0);
  const asOf = useAsOf();
  // a change of role or scope while Home is open asks again, as team.changed does
  const view = useCachedRead(() => actions.teamSummary(), [teamVersion, authz]);
  useRefreshOnFocus(view.reload);
  const d = view.data;
  const row = (key: string, n: number | undefined, tone: Tone): Figure[] => (n ? [{ key, label: t(`fieldScreens.home.team.${key}`), value: formatCount(n, i18n.language), tone }] : []);
  // A block the person may not see is null: no line for it (never a zero).
  const figures: Figure[] = d?.total
    ? [
        ...(d.attendance ? [{ key: 'checkedIn', label: t('fieldScreens.home.team.checkedIn'), value: t('fieldScreens.home.ofTotal', { n: d.attendance.checkedIn + d.attendance.onBreak, total: d.total }), tone: 'success' as const }] : []),
        ...row('notCheckedIn', d.attendance?.notCheckedIn, 'warning'),
        ...(d.visits ? [{ key: 'visits', label: t('fieldScreens.home.team.visits'), value: visitCountsText(t, countsOf(d.visits), i18n.language) }] : []),
        ...row('offline', d.tracking ? d.tracking.offline + d.tracking.gpsOff : 0, 'neutral'),
        ...row('tasksOverdue', d.tasks?.overdue, 'danger'),
        ...row('exceptions', d.exceptions?.open, 'danger'),
      ]
    : [];
  return (
    <HomeCard
      testID="home-team" icon="team" title={t('team.title')}
      loading={view.loading && !view.data}
      error={!view.data && online && view.error ? errorText(view.error) : null}
      onRetry={() => void view.reload()}
      empty={d?.total ? t('fieldScreens.home.team.countOnly', { count: d.total }) : d ? t('team.empty') : t('team.offlineEmpty')}
      figures={figures} note={asOf(view.fetchedAt, view.error)} href="/(app)/(tabs)/team"
    />
  );
});

const ApprovalsCard = memo(function ApprovalsCard() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  // The inbox on the phone: what shows before the server answered, and a reason to ask again (I decided one).
  const local = useLocalQuery(async () => (await repos.approvals.list()).filter(isPending).length, []);
  const view = useCachedRead(() => (local.data === null && !local.error ? Promise.resolve({ cached: null }) : actions.approvalCount()), [local.data, local.error]);
  useRefreshOnFocus(view.reload);
  const waiting = view.data?.mine ?? local.data ?? 0;
  const failed = online ? view.error : null;
  return (
    <HomeCard
      testID="home-approvals" icon="approvals" title={t('approvals.title')} tone={waiting ? 'warning' : 'primary'}
      // Nothing on the phone means "nothing waits" only once the server said so.
      loading={!waiting && !view.data && !view.error}
      error={!waiting && !view.data && failed ? errorText(failed) : null}
      onRetry={() => {
        local.reload();
        void view.reload();
      }}
      empty={online || view.data ? t('fieldScreens.home.approvalsNone') : t('fieldScreens.home.approvalsOffline')}
      figures={waiting ? [{ key: 'waiting', label: t('fieldScreens.home.approvalsWaiting'), value: formatCount(waiting, i18n.language), tone: 'warning' }] : []}
      note={waiting && (!online || failed) ? t('fieldScreens.home.approvalsKept') : null}
      href="/(app)/approvals"
    />
  );
});

const CARD: Record<HomeCardKey, ComponentType> = { team: TeamCard, approvals: ApprovalsCard, tasks: TasksCard, claims: ClaimsCard, leave: LeaveCard };

/** The allowed cards, in the order of `HOME_CARDS`. */
export function HomeCards({ cards }: { cards: readonly HomeCardKey[] }) {
  return cards.map((key) => {
    const C = CARD[key];
    return <C key={key} />;
  });
}
