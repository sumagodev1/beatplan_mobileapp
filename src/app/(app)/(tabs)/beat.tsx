import { Spoken } from '../../../ui/spoken';
import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday } from '../../../core/app';
import { codeWords, label, stateOf } from '../../../core/workflow/workflow';
import { visitCategory, visitWorkflowOf } from '../../../core/workflow/visitWorkflow';
import { isRejectedVisit, ownDayCounts, visitPhase } from '../../../core/visitProgress';
import { visitCountsText } from '../../../ui/visitCounts';
import { formatDay } from '../../../i18n';
import { Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SearchBar, SyncBadge } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';
import { Icon } from '../../../ui/icons';
import { hasPosition, type MapPoint } from '../../../core/map/provider';
import { MapSwitch, PlaceMap, useMapMode } from '../../../ui/map/PlaceMap';
import { font, radius, spacing, useTheme } from '../../../ui/theme';
import { ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate } from '../../../ui/permissionGate';
import { isModuleEnabled } from '../../../core/modules';
import { beatsForDay, beatsForWeek, type Beat as BeatRecord } from '../../../core/beats';
import { dayInfo, localizedName, parseCalendar, parseOrgSettings, weekOf } from '../../../core/calendar';
import { useMasters } from '../../../ui/customers';
import type { Customer } from '../../../core/db/models';
import { MASTER_LIST } from '../../../core/masterLists';
import { canViewPlans } from '../../../core/authz';
import { dayPlan, itemsWithoutVisit, sourceBadge, type PlanItem } from '../../../core/plans';
import { PLAN_LISTS, PlanHistoryLine, PlanSourceBadge, usePlanHistoryText } from '../../../ui/plans';
import { WithNavigate } from '../../../ui/navigateButton';
import { WeekPlan } from '../../../ui/weekPlan';

const TONE = { OPEN: 'info', IN_PROGRESS: 'warning', DONE: 'success', CANCELLED: 'danger' } as const;
type Filter = 'all' | 'pending' | 'done';
type View_ = 'visits' | 'plan' | 'beats';
type Span = 'day' | 'week';

/** Needs the `visits` module (PHASE3_CONTRACT §4). */
export default function BeatRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="visits">
      <PermissionGate capability="visits.view" title={t('tabs.beat')}>
        <Beat />
      </PermissionGate>
    </ModuleGate>
  );
}

function Beat() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const boot = useApp((s) => s.bootstrap);
  const syncing = useApp((s) => s.syncing);
  // H3: the organization's day (tenant time zone), never the device date.
  const today = useOrgToday();
  // PHASE8 §3: today's visits with the plan item that created each one (source badge + history), and the items of the
  // published daily plan whose visit is not on the phone yet.
  const plansOn = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'beat_planning') && canViewPlans(s.bootstrap));
  const meId = useApp((s) => s.bootstrap?.user.id ?? null);
  const { data: pq, loading, error, reload } = useLocalQuery(async () => {
    // Review B4: my own visits only (a manager's phone also holds the team's, for a later team view).
    const visits = await repos.visits.listForDate(today, meId ? { mine: meId } : undefined);
    // The day on a map: a visit is drawn where its customer is saved.
    const places = new Map((await repos.customers.byIds([...new Set(visits.map((v) => v.customerId))])).filter(hasPosition).map((c) => [c.id, { lat: c.lat!, lng: c.lng! }]));
    const plans = await repos.plans.overlapping(today, today);
    if (!plansOn) return { visits, places, plans, byVisit: new Map<string, PlanItem>(), waiting: [] as PlanItem[] };
    const byVisit = await repos.plans.itemsForVisits(visits.map((v) => v.id));
    const day = dayPlan(plans, today);
    const waiting = day?.published ? itemsWithoutVisit(day.items, new Set(visits.map((v) => v.id))) : [];
    return { visits, places, plans, byVisit, waiting };
  }, [today, plansOn, meId]);
  const data = pq?.visits ?? null;
  const planMasters = useMasters(PLAN_LISTS);
  const historyText = usePlanHistoryText(planMasters.labelOf);
  const [q, setQ] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  // PHASE7 §5/§8: "My beats" (assigned beats with their customer sequence, read-only) beside the day's visits.
  const beatsOn = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'beat_planning'));
  const [view, setView] = useState<View_>('visits');
  const showBeats = beatsOn && view === 'beats';
  const showPlan = plansOn && view === 'plan';

  const all = useMemo(() => data ?? [], [data]);
  // Workflow state categories (tenant data): DONE = done (green tick, counted); CANCELLED (missed, cancelled) = closed —
  // shown with its own state, neither done nor pending; everything else is pending.
  // H3: closed on the phone but not taken by the server yet → waiting / refused, never done.
  const phase = (v: (typeof all)[number]) => visitPhase(boot, v);
  // P11-M103: names and colours from the visit's own workflow version; a state this phone cannot name reads as words.
  const stateIn = (v: (typeof all)[number]) => { const wf = visitWorkflowOf(boot, v); return wf ? stateOf(wf, v.status) : undefined; };
  const nameOf = (v: (typeof all)[number]) => label(stateIn(v)?.labels, i18n.language, codeWords(v.status));
  const progress = t('visitCount.done', { counts: visitCountsText(t, ownDayCounts(boot, all, pq?.plans ?? []), i18n.language) });
  const needle = q.trim().toLowerCase();
  const shown = all
    .map((v, index) => ({ v, index }))
    .filter(({ v }) => (filter === 'all' ? true : filter === 'done' ? phase(v) === 'done' : ['open', 'waiting', 'refused'].includes(phase(v))))
    .filter(({ v }) => !needle || `${v.customerName ?? ''} ${v.customerAddress ?? ''}`.toLowerCase().includes(needle));

  const points: MapPoint[] = shown.flatMap(({ v }) => {
    const at = pq?.places.get(v.customerId);
    const ph = phase(v);
    return at ? [{ ...at, id: v.id, title: v.customerName ?? '—', detail: [v.sequence !== null ? t('beat.sequence', { n: v.sequence }) : null, nameOf(v)].filter(Boolean).join(' · '), tone: ph === 'done' ? 'success' : ph === 'closed' || ph === 'refused' ? 'danger' : 'primary' }] : [];
  });
  const map = useMapMode(points.length, 'list');

  const header = (
    <ScreenHeader
      menu
      title={t('beat.title')}
      subtitle={all.length ? `${formatDay(new Date(), i18n.language)} · ${progress}` : formatDay(new Date(), i18n.language)}
    >
      <SearchBar
        testID="beat-search"
        label={t('common.search')}
        placeholder={t('beat.searchPlaceholder')}
        value={q}
        onChangeText={setQ}
        onFilter={() => setShowFilter((s) => !s)}
        filterActive={showFilter || filter !== 'all'}
        filterTestID="beat-filter"
        filterLabel={t('beat.filter')}
      />
    </ScreenHeader>
  );

  const segment = beatsOn ? (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}>
      <Choice
        hideLabel
        label={t('beat.view')}
        testIDPrefix="beat-view"
        value={view}
        onChange={(v) => setView(v as View_)}
        options={[
          { value: 'visits', label: t('beat.viewVisits') },
          ...(plansOn ? [{ value: 'plan', label: t('plan.viewWeek') }] : []),
          { value: 'beats', label: t('beat.viewBeats') },
        ]}
      />
    </View>
  ) : null;

  if (showPlan) {
    return (
      <Screen testID="beat-screen" header={<ScreenHeader menu title={t('plan.weekTitle')} subtitle={formatDay(new Date(), i18n.language)} />} scroll={false} padded={false}>
        {segment}
        <WeekPlan />
      </Screen>
    );
  }

  if (showBeats) {
    return (
      <Screen testID="beat-screen" header={<ScreenHeader menu title={t('beat.myBeats')} subtitle={formatDay(new Date(), i18n.language)} />} scroll={false} padded={false}>
        {segment}
        <MyBeats />
      </Screen>
    );
  }

  return (
    <Screen testID="beat-screen" header={header} scroll={false} padded={false}>
      {segment}
      <DayBanner />
      {showFilter ? (
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}>
          <Choice
            label={t('beat.filter')}
            testIDPrefix="beat-filter"
            value={filter}
            onChange={(v) => setFilter(v as Filter)}
            options={[
              { value: 'all', label: t('beat.filterAll') },
              { value: 'pending', label: t('beat.filterPending') },
              { value: 'done', label: t('beat.filterDone') },
            ]}
          />
        </View>
      ) : null}
      {map.supported && all.length ? <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}><MapSwitch testID="beat-map-view" state={map} /></View> : null}
      {loading ? (
        <View style={{ padding: spacing.lg }}><Loading variant="list" /></View>
      ) : error ? (
        <ErrorView message={t('common.loadFailed')} onRetry={reload} />
      ) : map.mode === 'map' ? (
        <View style={{ flex: 1, paddingTop: spacing.md }}>
          <PlaceMap testID="beat-map" points={points} missing={shown.length - points.length} onFail={map.fail} onOpen={{ title: t('home.openVisit'), go: (id) => router.push(`/(app)/visit/${id}`) }} />
        </View>
      ) : (
        <FlatList
          data={shown}
          keyExtractor={({ v }) => v.id}
          contentContainerStyle={{ padding: spacing.lg, paddingTop: spacing.xl, gap: spacing.md, paddingBottom: spacing.xxl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void actions.syncNow(true)} tintColor={theme.primary} colors={[theme.primary]} />}
          ListEmptyComponent={<Empty icon="route" message={all.length ? t('beat.noMatch') : t('beat.empty')} />}
          ListFooterComponent={
            pq?.waiting.length ? (
              <Card testID="plan-waiting">
                <Row style={{ gap: spacing.sm }}>
                  <Icon name="cloudUpload" size={18} color={theme.info} />
                  <Text style={{ flex: 1, color: theme.text, fontSize: font.sm, fontWeight: '600' }}>{t('plan.waitingVisits', { count: pq.waiting.length })}</Text>
                </Row>
                {pq.waiting.map((w) => (
                  <Text key={w.id} numberOfLines={1} style={{ color: theme.textMuted, fontSize: font.sm }}>{[w.sequence !== null ? t('beat.sequence', { n: w.sequence }) : null, w.customerName ?? '—'].filter(Boolean).join(' · ')}</Text>
                ))}
              </Card>
            ) : undefined
          }
          renderItem={({ item: { v: item, index } }) => {
            const category = visitCategory(boot, item);
            const rejected = isRejectedVisit(item) ? t('flags.UNPLANNED_REJECTED') : null;
            // An unplanned visit has no stop (sequence null): no made-up number.
            const seqN = item.sequence;
            const seq = seqN !== null ? t('beat.sequence', { n: seqN }) : null;
            const ph = phase(item);
            const stateText = nameOf(item);
            const status = ph === 'waiting' ? t('visit.phaseWaiting', { status: stateText }) : ph === 'refused' ? t('visit.phaseRefused') : stateText;
            // Screen readers hear the whole card at once: stop, customer, workflow status and sync state.
            const planItem = pq?.byVisit.get(item.id) ?? null;
            const place = pq?.places.get(item.customerId);
            const history = planItem ? historyText(planItem) : null;
            const badge = planItem ? sourceBadge(planItem) : null;
            const a11y = [seq, item.customerName ?? '—', status, rejected, item.joint ? t('visit.joint.badge') : null, badge ? t(badge.key) : null, history, t(`status.${item.syncStatus}`)].filter(Boolean).join(', ');
            return (
              <WithNavigate testID={`visit-navigate-${index}`} to={['done', 'closed'].includes(ph) || !place ? null : { ...place, name: item.customerName }}>
              <Card testID={`visit-card-${index}`} onPress={() => router.push(`/(app)/visit/${item.id}`)} accessibilityLabel={a11y}>
                <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
                  <View
                    testID={`visit-mark-${index}-${ph}`}
                    style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: ph === 'done' ? theme.successBg : ph === 'closed' || ph === 'refused' ? theme.dangerBg : ph === 'waiting' ? theme.infoBg : theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}
                  >
                    {ph === 'done' ? (
                      <Icon name="check" size={20} color={theme.success} />
                    ) : ph === 'closed' ? (
                      <Icon name="close" size={20} color={theme.danger} />
                    ) : ph === 'refused' ? (
                      <Icon name="warning" size={20} color={theme.danger} />
                    ) : ph === 'waiting' ? (
                      <Icon name="cloudUpload" size={20} color={theme.info} />
                    ) : seqN !== null ? (
                      <Text style={{ color: theme.primaryText, fontWeight: '800', fontSize: font.md }}>{seqN}</Text>
                    ) : (
                      <Icon name="visit" size={20} color={theme.primaryText} />
                    )}
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text numberOfLines={2} style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{item.customerName ?? '—'}</Text>
                    {item.customerAddress ? (
                      <Row style={{ gap: 4 }}>
                        <Icon name="visit" size={13} color={theme.textMuted} />
                        <Text numberOfLines={1} style={{ flex: 1, color: theme.textMuted, fontSize: font.sm }}>{item.customerAddress}</Text>
                      </Row>
                    ) : null}
                  </View>
                  <Icon name="chevronRight" size={16} color={theme.textMuted} />
                </Row>
                <Row style={{ flexWrap: 'wrap', marginLeft: 56 }}>
                  {seq ? <Pill label={seq} /> : null}
                  <Pill label={status} tone={ph === 'refused' ? 'danger' : ph === 'waiting' ? 'info' : category ? TONE[category] : 'neutral'} />
                  {rejected ? <Pill testID={`visit-rejected-${index}`} icon="flag" tone="warning" label={rejected} /> : null}
                  {planItem ? <PlanSourceBadge item={planItem} testID={`visit-source-${index}`} /> : null}
                  {item.joint ? <Pill testID={`visit-joint-${index}`} icon="team" tone="info" label={t('visit.joint.badge')} /> : null}
                  <SyncBadge status={item.syncStatus} />
                </Row>
                {history ? <View style={{ marginLeft: 56 }}><PlanHistoryLine text={history} testID={`visit-history-${index}`} /></View> : null}
              </Card>
              </WithNavigate>
            );
          }}
        />
      )}
    </Screen>
  );
}

/** Today is a holiday / weekly off of the employee's calendar (stored offline with the bootstrap, PHASE7 §1). */
function DayBanner() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const rawCal = useApp((s) => s.bootstrap?.calendar);
  const settings = useMemo(() => parseOrgSettings(rawSettings), [rawSettings]);
  const cal = useMemo(() => parseCalendar(rawCal), [rawCal]);
  const today = useOrgToday();
  if (!settings && !cal) return null;
  const info = dayInfo(today, settings, cal);
  if (info.workingDay && !info.holiday && !info.weeklyOff) return null;
  const text = info.holiday
    ? t(info.holiday.optional ? 'beat.optionalHoliday' : 'beat.holiday', { name: localizedName(info.holiday, i18n.language) })
    : t(info.weeklyOff === 'HALF' ? 'beat.halfDayOff' : 'beat.weeklyOff');
  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md }}>
      <Card testID="beat-day-banner">
        <Row style={{ gap: spacing.sm }}>
          <Icon name="calendar" size={18} color={theme.info} />
          <Text style={{ flex: 1, color: theme.text, fontSize: font.md, fontWeight: '600' }}>{text}</Text>
        </Row>
      </Card>
    </View>
  );
}

/** Assigned beats for today or this week, each with its customers in sequence (read-only, offline). */
function MyBeats() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const syncing = useApp((s) => s.syncing);
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const weekStart = useMemo(() => parseOrgSettings(rawSettings)?.weekStart ?? 'MON', [rawSettings]);
  const [span, setSpan] = useState<Span>('day');
  const masters = useMasters(BEAT_LISTS);
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const beats = await repos.beats.list();
    const ids = [...new Set(beats.flatMap((b) => b.customers.map((c) => c.customerId)))];
    const customers = await repos.customers.byIds(ids);
    return { beats, customers: new Map(customers.map((c) => [c.id, c])) };
  });
  const today = useOrgToday();
  const week = useMemo(() => weekOf(today, weekStart), [today, weekStart]);
  const rows: { beat: BeatRecord; days: string[] }[] = useMemo(() => {
    const beats = data?.beats ?? [];
    return span === 'day' ? beatsForDay(beats, today).map((b) => ({ beat: b, days: [today] })) : beatsForWeek(beats, week);
  }, [data, span, today, week]);
  const dayName = (d: string) => formatDay(d, i18n.language);
  // UI review M18: each beat is a summary card; its stops are separate rows of the same FlatList (virtualized, so a
  // 60-stop beat never becomes one tall card). Collapsed by default, except when there is a single beat.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (id: string) => toggled[id] ?? rows.length === 1;
  const items: BeatItem[] = useMemo(() => {
    const out: BeatItem[] = [];
    for (const r of rows) {
      out.push({ kind: 'beat', key: `b:${r.beat.id}`, ...r });
      if (toggled[r.beat.id] ?? rows.length === 1) {
        for (const bc of r.beat.customers) out.push({ kind: 'stop', key: `s:${r.beat.id}:${bc.customerId}`, beatId: r.beat.id, n: bc.sequence, customerId: bc.customerId });
      }
    }
    return out;
  }, [rows, toggled]);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md }}>
        <Choice
          label={t('beat.span')}
          testIDPrefix="beat-span"
          value={span}
          onChange={(v) => setSpan(v as Span)}
          options={[
            { value: 'day', label: t('beat.spanToday') },
            { value: 'week', label: t('beat.spanWeek') },
          ]}
        />
      </View>
      <DayBanner />
      {loading ? (
        <View style={{ padding: spacing.lg }}><Loading variant="list" /></View>
      ) : error ? (
        <ErrorView message={t('common.loadFailed')} onRetry={reload} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(r) => r.key}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
          initialNumToRender={12}
          windowSize={7}
          refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void actions.syncNow(true)} tintColor={theme.primary} colors={[theme.primary]} />}
          ListEmptyComponent={<Empty icon="route" message={span === 'day' ? t('beat.noBeatsToday') : t('beat.noBeatsWeek')} />}
          ListFooterComponent={rows.length ? <Text style={{ color: theme.textMuted, fontSize: font.sm, textAlign: 'center', marginTop: spacing.md }}>{t('beat.readOnly')}</Text> : undefined}
          renderItem={({ item }) => {
            if (item.kind === 'stop') {
              return (
                <View style={{ paddingLeft: spacing.lg }}>
                  <BeatStop n={item.n} customer={data?.customers.get(item.customerId) ?? null} />
                </View>
              );
            }
            const { beat, days } = item;
            const open = isOpen(beat.id);
            // With "Show the stops" in the card its lines stay apart, so the button can be reached.
            const spoken = beat.customers.length ? null : [
              localizedName(beat, i18n.language), beat.code, beat.territoryName, t('beat.customerCount', { count: 0 }), ...(span === 'week' ? days.map(dayName) : []),
              beat.frequency ? (masters.labelOf(MASTER_LIST.visitFrequency, beat.frequency) ?? beat.frequency) : null,
              beat.priority ? (masters.labelOf(MASTER_LIST.priority, beat.priority) ?? beat.priority) : null,
            ].filter(Boolean).join(', ');
            return (
              <Card testID={`beat-card-${beat.id}`}>
                <Spoken testID={`beat-spoken-${beat.id}`} label={spoken}>
                <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
                  <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="route" size={20} color={theme.primaryText} />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{localizedName(beat, i18n.language)}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{[beat.code, beat.territoryName, t('beat.customerCount', { count: beat.customers.length })].filter(Boolean).join(' · ')}</Text>
                  </View>
                </Row>
                <Row style={{ flexWrap: 'wrap' }}>
                  {span === 'week' ? days.map((d) => <Pill key={d} tone={d === today ? 'primary' : 'neutral'} label={dayName(d)} />) : null}
                  {beat.frequency ? <Pill label={masters.labelOf(MASTER_LIST.visitFrequency, beat.frequency) ?? beat.frequency} /> : null}
                  {beat.priority ? <Pill tone="warning" icon="flag" label={masters.labelOf(MASTER_LIST.priority, beat.priority) ?? beat.priority} /> : null}
                </Row>
                {beat.customers.length ? (
                  <Button
                    testID={`beat-toggle-${beat.id}`}
                    variant="ghost"
                    icon={open ? 'chevronUp' : 'chevronDown'}
                    title={open ? t('beat.hideStops') : t('beat.showStops', { count: beat.customers.length })}
                    onPress={() => setToggled((m) => ({ ...m, [beat.id]: !open }))}
                  />
                ) : null}
                </Spoken>
              </Card>
            );
          }}
        />
      )}
    </View>
  );
}
const BEAT_LISTS = [MASTER_LIST.visitFrequency, MASTER_LIST.priority];
type BeatItem =
  | { kind: 'beat'; key: string; beat: BeatRecord; days: string[] }
  | { kind: 'stop'; key: string; beatId: string; n: number; customerId: string };

function BeatStop({ n, customer }: { n: number; customer: Customer | null }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const content = (
    <Row style={{ gap: spacing.md }}>
      <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: theme.neutralBg, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: font.sm }}>{n}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={{ color: customer ? theme.text : theme.textMuted, fontSize: font.md, fontWeight: '600' }}>{customer?.name ?? t('beat.customerNotOnPhone')}</Text>
        {customer?.address ? <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: font.sm }}>{customer.address}</Text> : null}
      </View>
      {customer ? <Icon name="chevronRight" size={16} color={theme.textMuted} /> : null}
    </Row>
  );
  if (!customer) return <View testID={`beat-stop-missing-${n}`} style={{ minHeight: 44, justifyContent: 'center' }}>{content}</View>;
  return (
    <WithNavigate testID={`beat-stop-navigate-${customer.id}`} to={customer}>
    <Card testID={`beat-stop-${customer.id}`} onPress={() => router.push({ pathname: '/(app)/customer/[id]', params: { id: customer.id } })} accessibilityLabel={`${t('beat.sequence', { n })}, ${customer.name}`}>
      {content}
    </Card>
    </WithNavigate>
  );
}
