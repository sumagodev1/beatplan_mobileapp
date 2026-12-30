/**
 * "My plan" for the week on the Today tab (PHASE8 §3), read-only and offline: each day of the organization's week with
 * its plan in sequence — the published daily plan when there is one, else the weekly plan's items for that day
 * (marked "not published yet"). Every item shows its source badge and history. Holidays / weekly offs from the
 * calendar. "Request a change" opens the change request (online, permission + policy).
 */
import { Spoken } from './spoken';
import { useEffect, useMemo, useRef, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday, uuid } from '../core/app';
import { canRequestPlanChange, canSubmitOwnPlan } from '../core/authz';
import { addDays, dayInfo, localizedName, parseCalendar, parseOrgSettings, weekOf, weekParam } from '../core/calendar';
import { MASTER_LIST } from '../core/masterLists';
import { canSendForApproval, isLiveItem, planHasWork, latestChangeRequest, sourceBadge, stopsPerDay, UNKNOWN_ITEM_STATE, upcomingWeekPlans, weekPlan, type ClosedPlan, type DayPlan, type Plan, type PlanChangeSummary, type PlanItem, type PlanLoadWarning } from '../core/plans';
import { label } from '../core/workflow/workflow';
import { formatClock, formatCount, formatDateTime, formatDay, formatMonth, isSupported, LOCALE_TAG, webContext } from '../i18n';
import { cancelText } from '../core/ownPlan';
import type { MyWeekSummary } from '../core/weekSummary';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, SectionLabel } from './components';
import { useMasters } from './customers';
import { useErrorText, useLocalQuery } from './hooks';
import { Icon } from './icons';
import { DroppedWeekPlans, OwnDayPlans } from './ownPlans';
import { PLAN_LISTS, PlanHistoryLine, PlanSourceBadge, usePlanHistoryText } from './plans';
import { font, radius, spacing, useTheme } from './theme';
import { latinDigits } from '../core/digits';

/** Item states worth a pill on the week (PLANNED = the default, moved-away states are not on the day). */
const STATE_TONE: Partial<Record<PlanItem['state'], 'success' | 'danger' | 'warning'>> = { EXECUTED: 'success', MISSED: 'danger', PENDING: 'warning' };

type Row_ = { kind: 'day'; key: string; date: string; plan: DayPlan } | { kind: 'item'; key: string; item: PlanItem; onPhone: boolean };

/**
 * `at` = the week to open (a link): the week of a day, or of one of my weekly plans on this phone. Anything else, also a
 * plan that is not here (yet), opens the current week.
 */
export function WeekPlan({ at }: { at?: { week?: unknown; plan?: unknown } }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const syncing = useApp((s) => s.syncing);
  const online = useApp((s) => s.online);
  const mayChange = useApp((s) => canRequestPlanChange(s.bootstrap));
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const rawCal = useApp((s) => s.bootstrap?.calendar);
  const settings = useMemo(() => parseOrgSettings(rawSettings), [rawSettings]);
  const cal = useMemo(() => parseCalendar(rawCal), [rawCal]);
  const today = useOrgToday();
  const [thisWeek, setThisWeek] = useState(false);
  const named = weekParam(at?.week, today);
  const planId = !named && typeof at?.plan === 'string' && at.plan ? at.plan : null;
  const found = useLocalQuery(async () => {
    const mine = planId ? await repos.plans.overlapping(addDays(today, -UPCOMING_DAYS), addDays(today, UPCOMING_DAYS)) : [];
    return { start: mine.find((p) => p.id === planId && p.kind === 'WEEK')?.periodStart ?? null };
  }, [planId, today]);
  const shown = thisWeek ? today : (named ?? found.data?.start ?? today);
  const week = useMemo(() => weekOf(shown, settings?.weekStart ?? 'MON'), [shown, settings]);
  const current = week.includes(today);
  const masters = useMasters(PLAN_LISTS);
  const historyText = usePlanHistoryText(masters.labelOf);
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const plans = await repos.plans.overlapping(week[0]!, week[6]!);
    const days = weekPlan(plans, week);
    const visitIds = days.flatMap((d) => d.plan?.items.map((i) => i.visitId).filter((v): v is string => !!v) ?? []);
    // One IN query for the week's visits (review M12 / L10), not one look-up per item.
    const onPhone = await repos.visits.existing(visitIds);
    return { days, onPhone, any: plans.length > 0, lastChange: latestChangeRequest(plans) };
  }, [week.join(',')]);

  const rows: Row_[] = useMemo(() => {
    const out: Row_[] = [];
    for (const d of data?.days ?? []) {
      out.push({ kind: 'day', key: `d:${d.date}`, date: d.date, plan: d.plan });
      for (const item of d.plan?.items ?? []) out.push({ kind: 'item', key: `i:${item.id}`, item, onPhone: !!item.visitId && !!data?.onPhone.has(item.visitId) });
    }
    return out;
  }, [data]);

  if (loading || (planId && found.loading && !found.data)) return <View style={{ padding: spacing.lg }}><Loading variant="list" /></View>;
  if (error) return <ErrorView message={t('common.loadFailed')} onRetry={reload} />;

  // A change request covers the rest of the current week only.
  const changeButton = mayChange && data?.any && current ? (
    <View style={{ gap: spacing.xs }}>
      <Button
        testID="plan-change-open"
        variant="secondary"
        icon="edit"
        title={t('plan.change.open')}
        disabled={!online}
        onPress={() => router.push('/(app)/plan-change')}
      />
      {!online ? <Text style={{ color: theme.textMuted, fontSize: font.sm, textAlign: 'center' }}>{t('plan.change.needsOnline')}</Text> : null}
    </View>
  ) : undefined;

  return (
    <FlatList
      testID="week-plan"
      data={data?.any ? rows : []}
      keyExtractor={(r) => r.key}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
      initialNumToRender={14}
      windowSize={7}
      refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void actions.syncNow(true)} tintColor={theme.primary} colors={[theme.primary]} />}
      ListHeaderComponent={
        <View style={{ gap: spacing.md }}>
          {current ? null : (
            <Card testID="week-plan-other">
              <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{t('plan.upcoming.range', { from: formatDay(week[0]!, i18n.language), to: formatDay(week[6]!, i18n.language) })}</Text>
              <Button testID="week-plan-current" variant="secondary" icon="calendar" title={t('fieldScreens.plan.thisWeek')} onPress={() => setThisWeek(true)} />
            </Card>
          )}
          {/* No weekly plan on the phone → no figures card (it would only show zeros above the empty state). */}
          {data?.any ? <WeekSummaryCard date={current ? today : week[0]!} /> : null}
          {data?.lastChange ? <ChangeRequestLine change={data.lastChange} testID="plan-last-change" /> : null}
          {changeButton}
          {named ? <ClosedPlansOn date={named} /> : null}
          <DroppedWeekPlans />
          <OwnDayPlans />
          <UpcomingPlans week={week} />
        </View>
      }
      ListEmptyComponent={<Empty icon="calendar" message={t('plan.emptyWeek')} />}
      ListFooterComponent={data?.any ? <Text style={{ color: theme.textMuted, fontSize: font.sm, textAlign: 'center', marginTop: spacing.md }}>{t('plan.readOnly')}</Text> : undefined}
      renderItem={({ item: r }) => {
        if (r.kind === 'day') {
          const info = dayInfo(r.date, settings, cal);
          const off = info.holiday ? localizedName(info.holiday, i18n.language) : info.weeklyOff ? t('plan.weeklyOff') : null;
          const p = r.plan;
          return (
            <View testID={`plan-day-${r.date}`} accessibilityRole="header" style={{ marginTop: spacing.sm, gap: spacing.xs }}>
              <Row style={{ flexWrap: 'wrap', gap: spacing.sm }}>
                <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{formatDay(r.date, i18n.language)}</Text>
                {r.date === today ? <Pill tone="primary" label={t('plan.today')} /> : null}
                {p ? <Pill tone={p.published ? 'success' : 'neutral'} label={p.published ? t('plan.published') : t('plan.notPublished')} /> : null}
                {p?.plan.status ? <Pill label={label(p.plan.statusLabels ?? undefined, i18n.language, t('plan.state.UNKNOWN'))} /> : null}
              </Row>
              <Text style={{ color: theme.textMuted, fontSize: font.sm }}>
                {[off, p ? t('plan.stops', { count: p.items.filter(isLiveItem).length }) : t('plan.noPlanDay')].filter(Boolean).join(' · ')}
              </Text>
            </View>
          );
        }
        const it = r.item;
        const history = historyText(it);
        const badge = sourceBadge(it);
        const purpose = it.purpose ? masters.labelOf(MASTER_LIST.visitPurpose, it.purpose) : null;
        const priority = it.priority ? masters.labelOf(MASTER_LIST.priority, it.priority) : null;
        const window = it.timeFrom ? [formatClock(it.timeFrom, i18n.language), it.timeTo ? formatClock(it.timeTo, i18n.language) : null].filter(Boolean).join('–') : null;
        const a11y = [it.sequence !== null ? t('beat.sequence', { n: it.sequence }) : null, it.customerName ?? it.title ?? '—', badge ? t(badge.key) : null, history].filter(Boolean).join(', ');
        const customerId = it.customerId;
        const open = r.onPhone ? () => router.push(`/(app)/visit/${it.visitId}`) : customerId ? () => router.push({ pathname: '/(app)/customer/[id]', params: { id: customerId } }) : undefined;
        const name = it.customerName ?? it.title ?? (it.itemType === 'ACTIVITY' ? t('plan.activity') : t('beat.customerNotOnPhone'));
        return (
          <Card testID={`plan-item-${it.id}`} onPress={open} accessibilityLabel={a11y}>
            <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
              <View style={{ width: 36, height: 36, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
                {it.sequence !== null ? <Text style={{ color: theme.primaryText, fontWeight: '800', fontSize: font.sm }}>{it.sequence}</Text> : <Icon name="visit" size={16} color={theme.primaryText} />}
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text numberOfLines={2} style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{name}</Text>
                {window ? <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{window}</Text> : null}
              </View>
              {open ? <Icon name="chevronRight" size={16} color={theme.textMuted} /> : null}
            </Row>
            {/* No empty chip row: it would leave a blank gap under the name of a plain planned stop. */}
            {badge || STATE_TONE[it.state] || it.state === UNKNOWN_ITEM_STATE || purpose || priority ? (
              <Row testID={`plan-chips-${it.id}`} style={{ flexWrap: 'wrap', marginLeft: 48 }}>
                <PlanSourceBadge item={it} testID={`plan-source-${it.id}`} />
                {STATE_TONE[it.state] ? <Pill testID={`plan-state-${it.id}`} tone={STATE_TONE[it.state]} label={t(`plan.state.${it.state}`)} /> : null}
                {it.state === UNKNOWN_ITEM_STATE ? <Pill testID={`plan-state-${it.id}`} tone="neutral" label={t('plan.state.UNKNOWN')} /> : null}
                {purpose ? <Pill label={purpose} /> : null}
                {priority ? <Pill tone="warning" icon="flag" label={priority} /> : null}
              </Row>
            ) : null}
            {history ? <View style={{ marginLeft: 48 }}><PlanHistoryLine text={history} testID={`plan-history-${it.id}`} /></View> : null}
          </Card>
        );
      }}
    />
  );
}

/**
 * Simulator part 2 N6 (backend f7bdeee): opened from a notification for a day — my plans of that day that were
 * rejected or cancelled and have no live successor, with the reason and who decided. Online only (the plans pull only
 * sends a tombstone); nothing is shown offline or when there is none.
 */
export function ClosedPlansOn({ date }: { date: string }) {
  const { t, i18n } = useTranslation();
  const online = useApp((s) => s.online);
  const dataVersion = useApp((s) => s.dataVersion);
  const [closed, setClosed] = useState<{ key: string; list: ClosedPlan[] } | null>(null);
  const key = `${date}:${online}:${dataVersion}`;
  useEffect(() => {
    let live = true;
    actions.plansOn(date).then(
      (r) => live && setClosed({ key, list: r ? [r.closedWeek, r.closedDay].filter((x): x is ClosedPlan => !!x) : [] }),
      () => live && setClosed({ key, list: [] }),
    );
    return () => {
      live = false;
    };
  }, [date, key]);
  const list = closed?.key === key ? closed.list : [];
  if (!list.length) return null;
  return (
    <View testID="plans-closed" style={{ gap: spacing.sm }}>
      <SectionLabel text={t('plan.closed.title')} />
      {list.map((p) => {
        const why = cancelText(p.reason, p.status);
        const head = p.kind === 'WEEK'
          ? t('plan.closed.week', { from: formatDay(p.periodStart, i18n.language), to: formatDay(p.periodEnd, i18n.language) })
          : t('plan.closed.day', { day: formatDay(p.periodStart, i18n.language) });
        return (
          <Card key={p.id} testID={`plans-closed-${p.kind.toLowerCase()}`}>
            <Body style={{ fontWeight: '700' }}>{head}</Body>
            <Body testID={`plans-closed-${p.kind.toLowerCase()}-why`}>{t(why.key, why.params)}</Body>
            {p.decidedBy ? <Body muted>{t('plan.closed.by', { name: p.decidedBy.name, at: p.decidedAt ? formatDateTime(p.decidedAt, i18n.language) : '' }).replace(/, $/, '')}</Body> : null}
          </Card>
        );
      })}
    </View>
  );
}

/**
 * My week in figures (§11.6, review L13): `GET /mobile/plans/week-summary` — planned / done / missed / pending / carried
 * forward and adherence, as the server computes them (null → "—"). Online only; hidden offline, without a weekly plan or
 * when the request fails (the week list below stays the offline source).
 */
export function WeekSummaryCard({ date }: { date: string }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const online = useApp((s) => s.online);
  const dataVersion = useApp((s) => s.dataVersion);
  const [state, setState] = useState<{ key: string; summary: MyWeekSummary | null } | null>(null);
  const key = `${date}:${online}:${dataVersion}`;
  useEffect(() => {
    let live = true;
    // State changes only when the answer is there (never synchronously inside the effect).
    actions.myWeekSummary(date).then(
      (summary) => live && setState({ key, summary }),
      () => live && setState({ key, summary: null }),
    );
    return () => {
      live = false;
    };
  }, [date, key]);
  const s = state?.summary;
  if (!online || !s) return null;
  const n = (v: number | null) => (v === null ? '—' : formatCount(v, i18n.language));
  const pct = (v: number | null) => (v === null ? '—' : `${latinDigits(new Intl.NumberFormat(LOCALE_TAG[isSupported(i18n.language) ? i18n.language : 'en'], { maximumFractionDigits: 1 }).format(v))}%`);
  const cells: [string, string, string][] = [
    ['planned', t('plan.summary.planned'), n(s.figures.planned)],
    ['completed', t('plan.summary.completed'), n(s.figures.completed)],
    ['missed', t('plan.summary.missed'), n(s.figures.missed)],
    ['pending', t('plan.summary.pending'), n(s.figures.pending)],
    ['carriedForward', t('plan.summary.carriedForward'), n(s.figures.carriedForward)],
    ['adherencePct', t('plan.summary.adherence'), pct(s.figures.adherencePct)],
  ];
  return (
    <Card testID="week-summary">
      <Spoken testID="week-summary-spoken" label={[t('plan.summary.title'), ...cells.map(([, k, v]) => `${k} ${v}`)].join(', ')}>
      <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{t('plan.summary.title')}</Text>
      <Row style={{ flexWrap: 'wrap', gap: spacing.md }}>
        {cells.map(([id, k, v]) => (
          <View key={id} testID={`week-summary-${id}`} style={{ minWidth: 80, gap: 2 }}>
            <Text style={{ color: theme.textMuted, fontSize: font.xs }}>{k}</Text>
            <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{v}</Text>
          </View>
        ))}
      </Row>
      </Spoken>
    </Card>
  );
}

/** How far after the shown week the phone looks for my next weekly plans (the server's pull window decides what is there). */
const UPCOMING_DAYS = 70;

/**
 * §11.10 (B1) My next weekly plans: date range, status (the plan workflow's label — the manager's decision shows here
 * after the next sync), stops per day, and "Send for approval" on a draft when the role has `plan.record.submit`.
 * Online only for sending; one operationId per attempt (a retry after a lost answer is replayed by the server).
 */
export function UpcomingPlans({ week }: { week: readonly string[] }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const online = useApp((s) => s.online);
  const meId = useApp((s) => s.bootstrap?.user.id ?? null);
  const maySend = useApp((s) => canSubmitOwnPlan(s.bootstrap));
  const errorText = useErrorText();
  const start = week[0]!;
  const end = week[6]!;
  const { data } = useLocalQuery(async () => upcomingWeekPlans(await repos.plans.overlapping(start, addDays(end, UPCOMING_DAYS)), { start, end }, meId), [start, end, meId]);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const ops = useRef(new Map<string, string>());
  if (!data?.length) return null;
  const send = async (p: Plan) => {
    const key = `${p.id}:${p.version}`;
    if (!ops.current.has(key)) ops.current.set(key, uuid());
    setBusy(p.id);
    setResult(null);
    try {
      await actions.submitMyPlan(p, ops.current.get(key)!);
      setResult({ id: p.id, ok: true, text: t('plan.upcoming.sent') });
    } catch (e) {
      setResult({ id: p.id, ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <View testID="upcoming-plans" style={{ gap: spacing.sm }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{t('plan.upcoming.title')}</Text>
      {data.map((p) => {
        const perDay = stopsPerDay(p);
        const total = perDay.reduce((n, d) => n + d.count, 0);
        // backend e1311b2 (PLAN_EMPTY): nothing to send without a visit or an activity — said instead of the button
        const draftSide = maySend && canSendForApproval(p);
        const sendable = draftSide && planHasWork(p);
        const mine = result?.id === p.id ? result : null;
        return (
          <Card key={p.id} testID={`upcoming-plan-${p.id}`}>
            <Row style={{ flexWrap: 'wrap', gap: spacing.sm }}>
              <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>
                {t('plan.upcoming.range', { from: formatDay(p.periodStart, i18n.language), to: formatDay(p.periodEnd, i18n.language) })}
              </Text>
              {p.status ? <Pill testID={`upcoming-plan-status-${p.id}`} tone={p.statusCategory === 'CANCELLED' ? 'danger' : p.statusCategory === 'OPEN' ? 'neutral' : 'success'} label={label(p.statusLabels ?? undefined, i18n.language, p.status)} /> : null}
              {p.pendingApproval ? <Pill testID={`upcoming-plan-waiting-${p.id}`} tone="warning" label={t('plan.upcoming.waiting')} /> : null}
            </Row>
            <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{total ? t('plan.stops', { count: total }) : t('plan.upcoming.noStops')}</Text>
            {/* Stops per day as compact chips (the week list above stays the place for the stops themselves). */}
            {perDay.length ? (
              <Row style={{ flexWrap: 'wrap', gap: spacing.xs }}>
                {perDay.map((d) => (
                  <Pill key={d.date} testID={`upcoming-plan-day-${p.id}-${d.date}`} label={`${formatDay(d.date, i18n.language)} · ${formatCount(d.count, i18n.language)}`} />
                ))}
              </Row>
            ) : null}
            {sendable ? (
              <View style={{ gap: spacing.xs }}>
                <Button testID={`upcoming-plan-send-${p.id}`} icon="arrowUpRight" title={t('plan.upcoming.send')} disabled={!online || busy !== null} loading={busy === p.id} onPress={() => void send(p)} />
                {!online ? <Text style={{ color: theme.textMuted, fontSize: font.sm, textAlign: 'center' }}>{t('plan.upcoming.needsOnline')}</Text> : null}
              </View>
            ) : null}
            {draftSide && !sendable ? <Text testID={`upcoming-plan-empty-${p.id}`} style={{ color: theme.textMuted, fontSize: font.sm }}>{t('plan.upcoming.empty', webContext())}</Text> : null}
            <PlanLoadWarnings warnings={p.loadWarnings} testID={`upcoming-plan-warnings-${p.id}`} />
            {p.changeRequests.length ? <ChangeRequestLine change={latestChangeRequest([p])!} testID={`upcoming-plan-change-${p.id}`} /> : null}
            {mine ? <Text testID={`upcoming-plan-result-${p.id}`} style={{ color: mine.ok ? theme.success : theme.danger, fontSize: font.sm }}>{mine.text}</Text> : null}
          </Card>
        );
      })}
    </View>
  );
}

/**
 * P11-C50: what the plan's latest submission noted (others put work into it, or a customer twice a day). Information for
 * the person; the approver sees the same. Nothing when there is none.
 */
export function PlanLoadWarnings({ warnings, testID }: { warnings: readonly PlanLoadWarning[]; testID: string }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  if (!warnings.length) return null;
  const n = (v: number | null) => (v === null ? '—' : formatCount(v, i18n.language));
  return (
    <View testID={testID} style={{ gap: 2 }}>
      <Text style={{ color: theme.textMuted, fontSize: font.sm, fontWeight: '700' }}>{t('plan.loadWarning.title')}</Text>
      {warnings.map((w, i) => {
        const date = formatDay(w.date, i18n.language);
        const text = w.code === 'CAPACITY_EXCEEDED'
          ? t('plan.loadWarning.capacity', { date, planned: n(w.planned), max: n(w.max), count: w.customers.length, n: n(w.customers.length) })
          : w.code === 'EXCEEDS_PARENT'
            ? t('plan.loadWarning.month', { month: formatMonth(w.date.slice(0, 7), i18n.language), planned: n(w.planned), max: n(w.max) })
          : t('plan.loadWarning.duplicate', { date, names: w.customers.map((c) => c.name ?? t('beat.customerNotOnPhone')).join(', ') });
        return <Text key={`${w.code}-${w.date}-${i}`} testID={`${testID}-${i}`} style={{ color: theme.text, fontSize: font.sm }}>{text}</Text>;
      })}
    </View>
  );
}

const CHANGE_TONE: Record<PlanChangeSummary['status'], 'warning' | 'success' | 'danger' | 'neutral'> = { PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger', CANCELLED: 'neutral' };

/** My latest change request and the manager's decision (+ note), from the `plans` pull — readable offline. */
export function ChangeRequestLine({ change, testID }: { change: PlanChangeSummary; testID?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const note = change.status !== 'PENDING' && change.decisionComment ? change.decisionComment : null;
  return (
    <View testID={testID} style={{ gap: 2 }}>
      <Row style={{ flexWrap: 'wrap', gap: spacing.sm }}>
        <Pill testID={testID ? `${testID}-status` : undefined} tone={CHANGE_TONE[change.status]} label={t(`plan.change.last.${change.status}`)} />
      </Row>
      {note ? <Text testID={testID ? `${testID}-note` : undefined} style={{ color: theme.textMuted, fontSize: font.sm }}>{t('plan.change.last.note', { note })}</Text> : null}
    </View>
  );
}
