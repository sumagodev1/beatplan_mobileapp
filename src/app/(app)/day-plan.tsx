import { useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, draftKey, repos, useApp, useOrgToday, uuid } from '../../core/app';
import { canPlanOwnDay, canRequestPlanChange, canViewApprovals } from '../../core/authz';
import { addDays, dayInfo, parseCalendar, parseOrgSettings, weekOf } from '../../core/calendar';
import { MASTER_LIST } from '../../core/masterLists';
import { isLiveItem, type OwnDayStart, type Plan } from '../../core/plans';
import {
  createDayPlanBody, DAY_PLAN_MAX_ITEMS, DAY_PLAN_NOTES_MAX, DAY_PLAN_REASON_MAX, DAY_PLAN_TITLE_MAX, editDayPlanBody, knownDayConflict, linesOf,
  DROPPED_KEEP_DAYS, DROPPED_OWN_PLAN, droppedNotes, droppedOf, ownPlanRefusal, ownPlanSteps, type DayPlanLine, type DroppedPlan,
} from '../../core/ownPlan';
import { orgDayOf, orgTimeZone } from '../../core/orgTime';
import { label } from '../../core/workflow/workflow';
import { formatClock, formatDay } from '../../i18n';
import { InlineError } from '../../ui/authComponents';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SearchBar, SectionTitle, TextField } from '../../ui/components';
import { useMasters } from '../../ui/customers';
import { useDraftAutosave } from '../../ui/forms/draftAutosave';
import { useCustomerSearch } from '../../ui/customerSearch';
import { DroppedWhy } from '../../ui/ownPlans';
import { ErrorAnchor, useFirstError } from '../../ui/firstError';
import { useErrorText, useLocalQuery } from '../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { DateButton } from '../../ui/team';
import { PlanLoadWarnings } from '../../ui/weekPlan';
import { spacing } from '../../ui/theme';

/**
 * My own daily plan (PHASE10 §11.9.1, P10-S5): write it, send it, take it back, change it while it is a draft. The calls
 * are online; what is typed is a draft on this phone until the server has it. `?id=` opens a plan, without it a new one.
 */
export default function DayPlanRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canPlanOwnDay(s.bootstrap));
  const { id } = useLocalSearchParams<{ id?: string }>();
  return (
    <ModuleGate module="beat_planning">
      <AllowedGate allowed={allowed} title={t('fieldScreens.plan.title')}>
        <DayPlan key={id ?? 'new'} id={id ?? null} />
      </AllowedGate>
    </ModuleGate>
  );
}

/** How far around today the phone looks for plans (what is there is the server's pull window). */
const LOOK_BACK_DAYS = 35;
const LOOK_AHEAD_DAYS = 120;
const DEFAULT_DAY_SEARCH = 14;
const LISTS = [MASTER_LIST.visitPurpose, MASTER_LIST.priority];

type Draft = { date?: string | null; notes?: string; reason?: string; lines?: DayPlanLine[]; base?: Plan | null; op?: { body: string; key: string } | null };
type Failure = { error: unknown; items: DayPlanLine[]; add: DayPlanLine[] };

function useCalendar() {
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const rawCal = useApp((s) => s.bootstrap?.calendar);
  return useMemo(() => {
    const settings = parseOrgSettings(rawSettings);
    const cal = parseCalendar(rawCal);
    return (d: string) => dayInfo(d, settings, cal);
  }, [rawSettings, rawCal]);
}

function DayPlan({ id }: { id: string | null }) {
  const { t, i18n } = useTranslation();
  const today = useOrgToday();
  const dKey = draftKey('plan', 'day', id ?? 'new');
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const plans = await repos.plans.overlapping(addDays(today, -LOOK_BACK_DAYS), addDays(today, LOOK_AHEAD_DAYS));
    const zone = orgTimeZone(useApp.getState().bootstrap);
    const notes = id ? droppedNotes(await repos.fieldRecords.list(DROPPED_OWN_PLAN), addDays(today, -DROPPED_KEEP_DAYS), (at) => orgDayOf(zone, new Date(at))) : [];
    return { plans, dropped: notes.find((n) => n.id === id) ?? null, draft: ((await actions.loadDraft(dKey))?.values ?? null) as Draft | null };
  }, [today, dKey]);
  // The server's answer to my last step, until the phone's copy is as new.
  const [answer, setAnswer] = useState<Plan | null>(null);
  const [round, setRound] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const online = useApp((s) => s.online);
  const mayDecide = useApp((s) => canViewApprovals(s.bootstrap));
  const ops = useRef(new Map<string, string>());

  const stored = id ? data?.plans.find((p) => p.id === id) ?? null : null;
  const plan = answer && (answer.version ?? 0) >= (stored?.version ?? 0) ? answer : stored;
  // §11.9.6: what I may do now is the server's word (the lock time passes without a change of the plan, so the synced copy
  // cannot know). Asked again after a refused step; without an answer the plan's state decides.
  const date = plan?.ownPlan ? plan.periodStart : null;
  const failed = !!failure;
  useEffect(() => {
    if (!online || !date) return;
    let alive = true;
    void actions.ownDayPlan(date).then(
      (p) => {
        if (!alive) return;
        if (p?.id === id) setAnswer((cur) => (cur && (cur.version ?? 0) > (p.version ?? 0) ? cur : p));
        else void actions.syncNow(); // cancelled or replaced: the sync removes the copy
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [online, date, id, stored?.version, failed]);

  // Backend f7bdeee: where a new plan starts — the first day I may plan (never today after the lock time) and the
  // horizon; asked once online. Offline (or an older server) the phone's calendar picks the day, the server still decides.
  const [start, setStart] = useState<{ value: OwnDayStart | null } | null>(null);
  useEffect(() => {
    if (id || !online) return;
    let alive = true;
    void actions.plansOn(today).then(
      (r) => alive && setStart({ value: r?.ownDay ?? null }),
      () => alive && setStart({ value: null }),
    );
    return () => {
      alive = false;
    };
  }, [id, online, today]);

  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const header = <ScreenHeader title={t('fieldScreens.plan.title')} onBack={goBack} backTestID="day-plan-back" />;
  if ((loading && !data) || (!id && online && !start)) return <Screen testID="day-plan-screen" header={header}><Loading variant="list" /></Screen>;
  if (error || !data) return <Screen testID="day-plan-screen" header={header}><ErrorView message={t('common.loadFailed')} onRetry={reload} /></Screen>;
  if (id && !stored && data.dropped) return <Screen testID="day-plan-screen" header={header}><Dropped plan={data.dropped} /></Screen>;
  if (id && !plan) {
    return (
      <Screen testID="day-plan-screen" header={header}>
        <Empty icon="calendar" message={t('fieldScreens.plan.notOnPhone')} />
        <Button testID="day-plan-sync" variant="secondary" icon="sync" title={t('sync.syncNow')} disabled={!online} onPress={() => void actions.syncNow(true)} />
      </Screen>
    );
  }

  /** Submit / withdraw: one key per step on one version, so a retry after a lost answer is the same request. */
  const step = async (p: Plan, action: 'submit' | 'withdraw') => {
    const k = `${action}:${p.id}:${p.version}`;
    if (!ops.current.has(k)) ops.current.set(k, uuid());
    return actions.ownPlanStep(p, action, ops.current.get(k)!);
  };
  const withdraw = async (p: Plan) => {
    setBusy(true);
    setFailure(null);
    try {
      setAnswer(await step(p, 'withdraw'));
      setRound((n) => n + 1);
    } catch (e) {
      setFailure({ error: e, items: [], add: [] });
    } finally {
      setBusy(false);
    }
  };

  const can = plan ? ownPlanSteps(plan, today, plan === answer) : null;
  const dropped = plan ? droppedOf(plan, today) : null;
  if (plan && dropped) {
    return (
      <Screen testID="day-plan-screen" header={header}>
        <Dropped plan={dropped} />
        <Stops plan={plan} />
      </Screen>
    );
  }
  if (plan && !can?.edit) {
    return (
      <Screen testID="day-plan-screen" header={header}>
        <PlanState plan={plan} />
        <Stops plan={plan} />
        {plan.lockedReason === 'LOCK_TIME' && !can?.withdraw ? <Body muted testID="day-plan-time-locked">{t('fieldScreens.plan.refused.LOCK_TIME')}</Body> : null}
        <Refusal failure={failure} date={plan.periodStart} />
        {/* §11.9.7: the server says I may decide this request myself; approve and reject are on the request's screen. */}
        {plan === answer && plan.canDecide && plan.approvalRequestId && mayDecide ? (
          <Button testID="day-plan-decide" icon="approvals" title={t('fieldScreens.plan.decide')} onPress={() => router.push({ pathname: '/(app)/approvals/[id]', params: { id: plan.approvalRequestId! } })} />
        ) : null}
        {can?.withdraw ? (
          <>
            {!online ? <Body muted testID="day-plan-offline">{t('fieldScreens.plan.offlineStep')}</Body> : null}
            <Button testID="day-plan-withdraw" variant="secondary" title={t('fieldScreens.plan.withdraw')} loading={busy} disabled={!online} onPress={() => void withdraw(plan)} />
            <Body muted testID="day-plan-withdraw-hint">{t(plan.lockedReason === 'LOCK_TIME' ? 'fieldScreens.plan.withdrawLateHint' : 'fieldScreens.plan.withdrawHint')}</Body>
          </>
        ) : null}
      </Screen>
    );
  }
  return (
    <Editor
      key={round}
      dKey={dKey}
      header={header}
      plan={plan}
      plans={data.plans}
      today={today}
      start={id ? null : (start?.value ?? null)}
      canSend={can?.send ?? true}
      draft={round ? null : data.draft}
      failure={failure}
      setFailure={setFailure}
      submit={(p) => step(p, 'submit')}
      onSaved={(p) => {
        setAnswer(p);
        setRound((n) => n + 1);
      }}
      lang={i18n.language}
    />
  );
}

function Stops({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  return (
    <Card testID="day-plan-stops">
      {plan.items.filter(isLiveItem).map((i) => <Body key={i.id}>{i.customerName ?? i.title ?? t('plan.activity')}</Body>)}
      {plan.ownPlan && plan.leftOut
        ? plan.items.filter((i) => i.state === 'CANCELLED').map((i) => <Body muted key={i.id} testID={`day-plan-left-out-${i.id}`}>{t('fieldScreens.plan.leftOut', { name: i.customerName ?? i.title ?? t('plan.activity') })}</Body>)
        : null}
      <PlanLoadWarnings warnings={plan.loadWarnings} testID="day-plan-warnings" />
    </Card>
  );
}

/** The plan is over: no state of the workflow and no steps, only what happened. */
function Dropped({ plan }: { plan: DroppedPlan }) {
  const { i18n } = useTranslation();
  return (
    <Card testID="day-plan-dropped">
      <Body style={{ fontWeight: '700' }}>{formatDay(plan.date, i18n.language)}</Body>
      <DroppedWhy plan={plan} testID="day-plan-dropped-week" />
    </Card>
  );
}

function PlanState({ plan }: { plan: Plan }) {
  const { t, i18n } = useTranslation();
  return (
    <Row testID="day-plan-state" style={{ flexWrap: 'wrap' }}>
      <Body style={{ fontWeight: '700' }}>{formatDay(plan.periodStart, i18n.language)}</Body>
      <OwnPlanPills plan={plan} />
      {plan.locked ? null : <Body muted>{t('fieldScreens.plan.draftHint')}</Body>}
    </Row>
  );
}

/** The state the server's workflow names, and whether someone still has to decide. */
function OwnPlanPills({ plan }: { plan: Plan }) {
  const { t, i18n } = useTranslation();
  const tone = plan.statusCategory === 'CANCELLED' ? 'danger' : plan.statusCategory === 'OPEN' ? 'neutral' : 'success';
  return (
    <>
      {plan.status ? <Pill testID={`own-plan-status-${plan.id}`} tone={tone} label={label(plan.statusLabels ?? undefined, i18n.language, t('plan.state.UNKNOWN'))} /> : null}
      {/* Sent without an approval request: the state says it; only a request the server names is "waiting". */}
      {plan.pendingApproval ? <Pill testID={`own-plan-waiting-${plan.id}`} tone="warning" label={t('plan.upcoming.waiting')} /> : null}
      {plan.published ? <Pill tone="success" label={t('plan.published')} /> : null}
    </>
  );
}

/** What the server (or the phone's own copy) says against it, with the way on where there is one. */
function Refusal({ failure, date, testID = 'day-plan-error', onFresh }: { failure: Failure | null; date: string | null; testID?: string; onFresh?: () => void }) {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const today = useOrgToday();
  // A change can be asked for in the current week only; another week is opened to look at.
  const mayChange = useApp((s) => canRequestPlanChange(s.bootstrap) && (!date || weekOf(today, parseOrgSettings(s.bootstrap?.orgSettings)?.weekStart ?? 'MON').includes(date)));
  if (!failure) return null;
  const r = ownPlanRefusal(failure.error, failure);
  // The server's lock time is a wall clock ('18:30'): shown in the organization's 12 / 24 h format like every other time.
  const time = r?.text.params?.time;
  const params = { ...r?.text.params, ...(typeof time === 'string' ? { time: formatClock(time, i18n.language) } : {}) };
  return (
    <View style={{ gap: spacing.sm }}>
      <InlineError testID={testID} message={r ? t(r.text.key, params) : errorText(failure.error)} />
      {r?.weekPlan ? (
        <Button
          testID={`${testID}-week`} variant="secondary" title={mayChange ? t('plan.change.open') : t('plan.viewWeek')}
          onPress={() => router.push(mayChange ? '/(app)/plan-change' : { pathname: '/(app)/plans', params: date ? { week: date } : {} })}
        />
      ) : null}
      {r?.existingId ? (
        <Button testID={`${testID}-existing`} variant="secondary" title={t('fieldScreens.plan.openExisting')} onPress={() => router.push({ pathname: '/(app)/day-plan', params: { id: r.existingId! } })} />
      ) : null}
      {r?.stale && onFresh ? <Button testID={`${testID}-fresh`} variant="secondary" icon="refresh" title={t('fieldScreens.plan.startFresh')} onPress={onFresh} /> : null}
    </View>
  );
}

function Editor({ dKey, header, plan, plans, today, start, canSend, draft, failure, setFailure, submit, onSaved, lang }: {
  dKey: string; header: React.ReactElement; plan: Plan | null; plans: Plan[]; today: string; start: OwnDayStart | null; canSend: boolean; draft: Draft | null;
  failure: Failure | null; setFailure: (f: Failure | null) => void; submit: (p: Plan) => Promise<Plan>; onSaved: (p: Plan) => void; lang: string;
}) {
  const { t } = useTranslation();
  const online = useApp((s) => s.online);
  const day = useCalendar();
  const masters = useMasters(LISTS);
  // The copy this edit started from: a newer plan on the server is refused as a conflict, never overwritten.
  const [base] = useState<Plan | null>(() => (plan ? (draft?.base ?? plan) : null));
  // Simulator part 2: today is never offered after the lock time (the server's word when online).
  const first = start?.todayLocked ? addDays(today, 1) : today;
  const last = start?.horizonEnd ?? undefined;
  const [date, setDate] = useState<string | null>(() => {
    if (plan) return plan.periodStart;
    if (draft?.date && draft.date >= first && (!last || draft.date <= last)) return draft.date;
    if (start) return start.firstDay;
    for (let n = 0; n < DEFAULT_DAY_SEARCH; n++) {
      const d = addDays(today, n);
      if (day(d).workingDay && !knownDayConflict(plans, d)) return d;
    }
    return null;
  });
  const [lines, setLines] = useState<DayPlanLine[]>(() => draft?.lines ?? (base ? linesOf(base) : []));
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [reason, setReason] = useState(draft?.reason ?? '');
  const [op, setOp] = useState(draft?.op ?? null);
  const [activity, setActivity] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ date?: string; lines?: string }>({});
  const firstError = useFirstError();
  const [busy, setBusy] = useState<'save' | 'send' | null>(null);
  const search = useCustomerSearch(lines.flatMap((l) => (l.customerId ? [l.customerId] : [])), date);
  const values = useMemo<Draft>(() => ({ date, notes, reason, lines, base, op }), [date, notes, reason, lines, base, op]);
  const snapshot = useMemo(() => ({ values: values as Record<string, unknown>, files: [] }), [values]);
  const autosave = useDraftAutosave(dKey, snapshot, true, { auto: true });

  const known = !base && date ? knownDayConflict(plans, date) : null;
  const off = !base && date && !known && !day(date).workingDay;
  const full = lines.length >= DAY_PLAN_MAX_ITEMS;
  const add = (l: Omit<DayPlanLine, 'key' | 'id' | 'purpose' | 'priority'>) => setLines((x) => [...x, { ...l, key: uuid(), id: null, purpose: null, priority: null }]);
  const patch = (key: string, p: Partial<DayPlanLine>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const moveUp = (n: number) => setLines((x) => [...x.slice(0, n - 1), x[n]!, x[n - 1]!, ...x.slice(n + 1)]);

  /** The same body keeps its key, also after an app restart; a changed body gets a new one. */
  const keyFor = async (body: unknown) => {
    const json = JSON.stringify(body);
    if (op?.body === json) return op.key;
    const next = { body: json, key: uuid() };
    setOp(next);
    await actions.saveDraft(dKey, { ...values, op: next }, []).catch(() => undefined);
    return next.key;
  };
  const run = async (kind: 'save' | 'send') => {
    const e = { ...(date ? {} : { date: t('fieldScreens.plan.needDate') }), ...(lines.length ? {} : { lines: t('fieldScreens.plan.needStops') }) };
    setErrors(e);
    if (!date || !lines.length) return firstError.show();
    setBusy(kind);
    setFailure(null);
    const fail = (error: unknown) => setFailure({ error, items: lines, add: lines.filter((l) => !l.id) });
    try {
      if (!base) {
        const body = createDayPlanBody(date, lines, notes, kind === 'send');
        const made = await actions.createOwnDayPlan(body, await keyFor(body));
        await autosave.clear();
        router.replace({ pathname: '/(app)/day-plan', params: { id: made.id } });
        return;
      }
      const body = editDayPlanBody(base, lines, reason.trim() || t('fieldScreens.plan.defaultReason'));
      const saved = body ? await actions.editOwnDayPlan(base.id, body, await keyFor(body)) : base;
      if (body) await autosave.clear();
      if (kind === 'save') return onSaved(saved);
      try {
        onSaved(await submit(saved));
      } catch (error) {
        // The changes are on the server; only the sending failed. It names the stops by the ids they have there.
        if (body) onSaved(saved);
        setFailure({ error, items: linesOf(saved), add: [] });
      }
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };
  const fresh = async () => {
    await autosave.clear();
    setFailure(null);
    if (plan) onSaved(plan);
    void actions.syncNow(true);
  };

  const wrong = failure ? ownPlanRefusal(failure.error, failure)?.lines : undefined;
  const purposes = masters.options(MASTER_LIST.visitPurpose);
  const priorities = masters.options(MASTER_LIST.priority);
  return (
    <Screen
      testID="day-plan-screen"
      firstError={firstError}
      header={header}
      offline={{ text: t('fieldScreens.plan.offline'), testID: 'day-plan-offline' }}
      footer={
        <View style={{ gap: spacing.sm }}>
          {canSend ? <Button testID="day-plan-send" title={t('fieldScreens.plan.send')} loading={busy === 'send'} disabled={!online || busy !== null} onPress={() => void run('send')} /> : null}
          <Button testID="day-plan-save" variant="secondary" title={t('fieldScreens.plan.save')} loading={busy === 'save'} disabled={!online || busy !== null} onPress={() => void run('save')} />
        </View>
      }
    >
      {draft?.lines ? <InfoNotice testID="day-plan-restored" title={t('forms.draft.restored')} /> : null}
      <Refusal failure={failure} date={date} onFresh={() => void fresh()} />
      {plan ? (
        <PlanState plan={plan} />
      ) : (
        <View style={{ gap: spacing.sm }}>
          <DateButton testID="day-plan-date" label={t('fieldScreens.plan.day')} value={date} today={today} min={plan ? today : first} max={plan ? undefined : last} error={errors.date ?? null} onChange={(d) => { setDate(d); setFailure(null); }} />
          {known && !failure ? <Refusal testID="day-plan-known" date={date} failure={{ error: known, items: [], add: [] }} /> : null}
          {off && !failure ? <Body testID="day-plan-day-off">{t('fieldScreens.plan.dayOff', { day: formatDay(date, lang) })}</Body> : null}
        </View>
      )}

      <SectionTitle title={t('plan.change.stops')} />
      {errors.lines && !lines.length ? <ErrorAnchor label={t('plan.change.stops')} error><InlineError testID="day-plan-lines-error" message={errors.lines} /></ErrorAnchor> : null}
      {lines.length ? null : <Body muted testID="day-plan-empty">{t('fieldScreens.plan.empty')}</Body>}
      {lines.map((l, n) => {
        const name = l.name || t('plan.activity');
        const about = [purposes.find((o) => o.value === l.purpose)?.label, priorities.find((o) => o.value === l.priority)?.label].filter(Boolean).join(' · ');
        return (
          <Card key={l.key} testID={`day-plan-line-${n}`}>
            <Body style={{ fontWeight: '700' }}>{`${n + 1}. ${name}`}</Body>
            {about ? <Body muted>{about}</Body> : null}
            {wrong?.[l.key] ? <InlineError testID={`day-plan-line-error-${n}`} message={t(wrong[l.key]!.key, wrong[l.key]!.params)} /> : null}
            {open === l.key ? (
              <>
                {purposes.length ? <Choice label={t('fieldScreens.plan.purpose')} testIDPrefix={`day-plan-purpose-${n}`} value={l.purpose} options={purposes} onChange={(v) => patch(l.key, { purpose: v === l.purpose ? null : v })} /> : null}
                {priorities.length ? <Choice label={t('fieldScreens.plan.priority')} testIDPrefix={`day-plan-priority-${n}`} value={l.priority} options={priorities} onChange={(v) => patch(l.key, { priority: v === l.priority ? null : v })} /> : null}
              </>
            ) : null}
            <Row style={{ flexWrap: 'wrap' }}>
              {purposes.length || priorities.length ? (
                <Button testID={`day-plan-details-${n}`} variant="ghost" title={t(open === l.key ? 'common.close' : 'fieldScreens.plan.details')} accessibilityHint={name} onPress={() => setOpen(open === l.key ? null : l.key)} />
              ) : null}
              {n ? <Button testID={`day-plan-up-${n}`} variant="ghost" icon="chevronUp" title={t('fieldScreens.plan.earlier')} accessibilityHint={name} onPress={() => moveUp(n)} /> : null}
              <Button testID={`day-plan-remove-${n}`} variant="ghost" icon="close" title={t('plan.change.undoAdd')} accessibilityHint={name} onPress={() => setLines((x) => x.filter((y) => y.key !== l.key))} />
            </Row>
          </Card>
        );
      })}

      {full ? (
        <Body muted testID="day-plan-full">{t('fieldScreens.plan.full', { count: DAY_PLAN_MAX_ITEMS })}</Body>
      ) : (
        <Card>
          <SearchBar testID="day-plan-search" label={t('plan.change.addTitle')} placeholder={t('plan.change.addSearch')} value={search.text} onChangeText={search.setText} />
          {search.found.map((c) => (
            <Button
              key={c.id} testID={`day-plan-add-${c.id}`} variant="ghost" icon="add" title={c.name}
              onPress={() => {
                add({ itemType: 'VISIT', customerId: c.id, name: c.name });
                search.setText('');
              }}
            />
          ))}
          {search.none ? <Body muted testID="day-plan-none">{t('fieldScreens.plan.noMatch')}</Body> : null}
          <TextField testID="day-plan-activity" label={t('fieldScreens.plan.activity')} value={activity} maxLength={DAY_PLAN_TITLE_MAX} onChangeText={setActivity} />
          <Button
            testID="day-plan-activity-add" variant="secondary" icon="add" title={t('fieldScreens.plan.addActivity')} disabled={!activity.trim()}
            onPress={() => {
              add({ itemType: 'ACTIVITY', customerId: null, name: activity.trim() });
              setActivity('');
            }}
          />
        </Card>
      )}
      {base ? (
        <TextField testID="day-plan-reason" label={t('fieldScreens.plan.reason')} value={reason} maxLength={DAY_PLAN_REASON_MAX} onChangeText={setReason} />
      ) : (
        <TextField testID="day-plan-notes" label={t('fieldScreens.plan.notes')} multiline value={notes} maxLength={DAY_PLAN_NOTES_MAX} onChangeText={setNotes} />
      )}
    </Screen>
  );
}
