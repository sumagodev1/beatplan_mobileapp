import { useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday, uuid } from '../../core/app';
import { canRequestPlanChange } from '../../core/authz';
import { dayInfo, parseCalendar, parseOrgSettings, weekOf } from '../../core/calendar';
import { changeable, changeableDays, changeRequestErrors, CHANGE_REASON_MAX, covers, isLiveItem, MOVED_AWAY_STATES, type Plan, type PlanChange, type PlanItem } from '../../core/plans';
import { formatDay } from '../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SearchBar, SectionTitle, TextField } from '../../ui/components';
import { InlineError } from '../../ui/authComponents';
import { useErrorText, useLocalQuery } from '../../ui/hooks';
import { ModuleGate, goHome } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { PlanSourceBadge } from '../../ui/plans';
import { ErrorAnchor, useFirstError } from '../../ui/firstError';
import { font, spacing, useTheme } from '../../ui/theme';

/**
 * Plan change request (PHASE8 §11.1): a field user proposes changes to a locked plan — drop a stop (`remove`), move it
 * to another day of the plan (`update` date), or add a {{customer}} on a day (`add`) — with a reason. ONLINE only
 * (`POST /mobile/plans/:id/change-requests`); the request goes to approval (`plan_change` in the approver's inbox) or is
 * applied at once by policy, and comes back as a new plan version through the `plans` pull. Needs module beat_planning,
 * gate `mobile.plan.change` and policy `planning.fieldCanProposeChanges` (core/authz `canRequestPlanChange`).
 */
export default function PlanChangeRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canRequestPlanChange(s.bootstrap));
  return (
    <ModuleGate module="beat_planning">
      <AllowedGate allowed={allowed} title={t('plan.change.title')}>
        <PlanChangeForm />
      </AllowedGate>
    </ModuleGate>
  );
}

type ItemChoice = 'KEEP' | 'REMOVE' | 'MOVE';
/** Customers offered per search. */
const CUSTOMER_SEARCH_LIMIT = 5;

function PlanChangeForm() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const today = useOrgToday();
  const rawCal = useApp((s) => s.bootstrap?.calendar);
  const settings = useMemo(() => parseOrgSettings(rawSettings), [rawSettings]);
  const cal = useMemo(() => parseCalendar(rawCal), [rawCal]);
  const week = useMemo(() => weekOf(today, settings?.weekStart ?? 'MON'), [today, settings]);
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const mine = (await repos.plans.overlapping(today, week[6]!)).filter((p) => p.kind === 'WEEK' || (p.kind === 'DAY' && covers(p, today)));
    // Only plans that take a change request: locked (a draft is edited by the manager) and not closed (§11.1).
    const plans = mine.filter(changeable);
    // Review L12: why there is nothing to change — the week's plan is still a draft, or it is closed, or there is none.
    const why: 'draft' | 'closed' | 'none' = mine.some((p) => !p.locked) ? 'draft' : mine.length ? 'closed' : 'none';
    return { plans, why, all: mine };
  }, [today, week.join(',')]);

  const [planId, setPlanId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, { choice: ItemChoice; date: string | null }>>({});
  const [adds, setAdds] = useState<{ customerId: string; name: string; date: string }[]>([]);
  const [addSearch, setAddSearch] = useState('');
  const [addDate, setAddDate] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const first = useFirstError();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; status: string } | null>(null);
  // One operationId per draft: a retry after a lost answer is replayed by the server (never two requests).
  const [operationId, setOperationId] = useState(() => uuid());
  // Review M15 / L11: customers come from a limited repository search (debounced), never the whole table in memory.
  const [candidates, setCandidates] = useState<{ id: string; name: string }[]>([]);
  const needle = addSearch.trim();
  const addedIds = adds.map((a) => a.customerId).join(',');
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      if (!needle) return setCandidates([]);
      void repos.customers.search(needle, CUSTOMER_SEARCH_LIMIT, addedIds ? addedIds.split(',') : []).then(
        (rows) => live && setCandidates(rows),
        () => live && setCandidates([]),
      );
    }, needle ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [needle, addedIds]);

  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const header = <ScreenHeader title={t('plan.change.title')} onBack={goBack} backTestID="plan-change-back" />;
  if (loading) return <Screen testID="plan-change-screen" header={header}><Loading variant="list" /></Screen>;
  if (error) return <Screen testID="plan-change-screen" header={header}><ErrorView message={t('common.loadFailed')} onRetry={reload} /></Screen>;
  const plans = data?.plans ?? [];
  if (!plans.length) {
    const message = data?.why === 'draft' ? t('plan.change.draft') : data?.why === 'closed' ? t('plan.change.closed') : t('plan.emptyWeek');
    return <Screen testID="plan-change-screen" header={header}><Empty icon="calendar" message={message} /></Screen>;
  }

  const plan: Plan = plans.find((p) => p.id === planId) ?? plans.find((p) => p.kind === 'DAY') ?? plans[0]!;
  // Stops still on their day (work already moved / cancelled is not offered again).
  // Unknown newer states are not offered either (review L7).
  const items = plan.items.filter((i) => i.date >= today && i.itemType === 'VISIT' && !MOVED_AWAY_STATES.has(i.state) && isLiveItem(i));
  // Only days the server takes: working days of my calendar, not a published day for a weekly plan (simulator run).
  const days = changeableDays(plan, week, today, data?.all ?? [], (d) => dayInfo(d, settings, cal).workingDay);
  const dayOpts = days.map((d) => ({ value: d, label: formatDay(d, i18n.language) }));
  const changes: PlanChange[] = [
    ...items.flatMap((i): PlanChange[] => {
      const c = choices[i.id];
      if (!c || c.choice === 'KEEP') return [];
      if (c.choice === 'REMOVE') return [{ action: 'REMOVE', itemId: i.id }];
      return c.date && c.date !== i.date ? [{ action: 'RESCHEDULE', itemId: i.id, date: c.date }] : [];
    }),
    ...adds.map((a): PlanChange => ({ action: 'ADD', customerId: a.customerId, date: a.date })),
  ];

  async function submit() {
    const e = changeRequestErrors({ reason, changes }, plan, today);
    setErrors(e);
    if (Object.keys(e).length) return first.show();
    setBusy(true);
    setErr(null);
    try {
      const res = await actions.requestPlanChange(plan, { operationId, reason, changes });
      setSent({ id: res.id, status: res.status });
    } catch (x) {
      setErr(errorText(x));
      first.show();
    } finally {
      setBusy(false);
    }
  }
  const edit = () => setOperationId(uuid());

  if (sent) {
    return (
      <Screen testID="plan-change-screen" header={header}>
        <Card testID="plan-change-sent">
          {/* APPROVED at once = applied without approval (reapproveOnEdit off / same-day ALLOWED); else waiting. */}
          <Body style={{ fontWeight: '700' }}>{sent.status === 'APPROVED' ? t('plan.change.appliedTitle') : t('plan.change.sentTitle')}</Body>
          <Body muted>{sent.status === 'APPROVED' ? t('plan.change.appliedBody') : t('plan.change.sentBody')}</Body>
        </Card>
        <Button testID="plan-change-done" title={t('plan.change.done')} onPress={goBack} />
      </Screen>
    );
  }

  const setItem = (i: PlanItem, choice: ItemChoice) => {
    edit();
    setChoices((m) => ({ ...m, [i.id]: { choice, date: choice === 'MOVE' ? (m[i.id]?.date ?? null) : null } }));
  };

  return (
    <Screen
      testID="plan-change-screen"
      firstError={first}
      header={header}
      footer={<Button testID="plan-change-submit" title={t('plan.change.submit')} loading={busy} disabled={!online} onPress={() => void submit()} />}
    >
      {!online ? <Body testID="plan-change-offline" muted>{t('plan.change.needsOnline')}</Body> : null}
      {plans.length > 1 ? (
        <Choice
          label={t('plan.change.which')}
          testIDPrefix="plan-change-plan"
          value={plan.id}
          onChange={(v) => {
            setPlanId(v);
            setChoices({});
            setAdds([]);
            edit();
          }}
          options={plans.map((p) => ({ value: p.id, label: p.kind === 'DAY' ? t('plan.change.todayPlan') : t('plan.change.weekPlan') }))}
        />
      ) : null}

      <SectionTitle title={t('plan.change.stops')} />
      {items.length ? null : <Body muted>{t('plan.noPlanDay')}</Body>}
      {items.map((i) => {
        const c = choices[i.id]?.choice ?? 'KEEP';
        return (
          <Card key={i.id} testID={`plan-change-item-${i.id}`}>
            <Row style={{ flexWrap: 'wrap' }}>
              <Text style={{ flex: 1, color: theme.text, fontSize: font.md, fontWeight: '700' }}>{i.customerName ?? '—'}</Text>
              <Pill label={formatDay(i.date, i18n.language)} />
              <PlanSourceBadge item={i} />
            </Row>
            <Choice
              hideLabel
              label={t('plan.change.what')}
              testIDPrefix={`plan-change-choice-${i.id}`}
              value={c}
              onChange={(v) => setItem(i, v as ItemChoice)}
              options={[
                { value: 'KEEP', label: t('plan.change.keep') },
                { value: 'REMOVE', label: t('plan.change.remove') },
                ...(dayOpts.length > 1 ? [{ value: 'MOVE', label: t('plan.change.move') }] : []),
              ]}
            />
            {c === 'MOVE' ? (
              <Choice
                label={t('plan.change.moveTo')}
                testIDPrefix={`plan-change-date-${i.id}`}
                value={choices[i.id]?.date ?? null}
                onChange={(d) => {
                  edit();
                  setChoices((m) => ({ ...m, [i.id]: { choice: 'MOVE', date: d } }));
                }}
                options={dayOpts.filter((o) => o.value !== i.date)}
              />
            ) : null}
          </Card>
        );
      })}

      <SectionTitle title={t('plan.change.addTitle')} />
      <Card>
        <Choice label={t('plan.change.addOn')} testIDPrefix="plan-change-add-date" value={addDate} onChange={setAddDate} options={dayOpts} />
        <SearchBar testID="plan-change-add-search" label={t('common.search')} placeholder={t('plan.change.addSearch')} value={addSearch} onChangeText={setAddSearch} />
        {candidates.map((c) => (
          <Button
            key={c.id}
            testID={`plan-change-add-${c.id}`}
            variant="ghost"
            icon="add"
            title={c.name}
            disabled={!addDate}
            onPress={() => {
              if (!addDate) return;
              edit();
              setAdds((a) => [...a, { customerId: c.id, name: c.name, date: addDate }]);
              setAddSearch('');
            }}
          />
        ))}
        {needle && !addDate ? <Body muted>{t('plan.change.pickDayFirst')}</Body> : null}
        {adds.map((a) => (
          <Row key={a.customerId} style={{ gap: spacing.sm }}>
            <Text style={{ flex: 1, color: theme.text }}>{`${a.name} · ${formatDay(a.date, i18n.language)}`}</Text>
            <Button
              variant="ghost"
              icon="close"
              title={t('plan.change.undoAdd')}
              testID={`plan-change-undo-${a.customerId}`}
              onPress={() => {
                edit();
                setAdds((x) => x.filter((y) => y.customerId !== a.customerId));
              }}
            />
          </Row>
        ))}
      </Card>

      <View style={{ gap: spacing.xs }}>
        <TextField
          testID="plan-change-reason"
          label={t('plan.change.reason')}
          placeholder={t('plan.change.reasonPlaceholder')}
          value={reason}
          onChangeText={(v) => {
            edit();
            setReason(v);
          }}
          multiline
          maxLength={CHANGE_REASON_MAX}
          error={errors.reason ? t(errors.reason, { max: CHANGE_REASON_MAX }) : null}
        />
        <ErrorAnchor plain label={errors.changes ? t(errors.changes) : ''} error={!!errors.changes}>
          {errors.changes ? <Text testID="plan-change-changes-error" accessibilityRole="alert" style={{ color: theme.danger, fontSize: font.sm }}>{t(errors.changes)}</Text> : null}
        </ErrorAnchor>
        <Body muted>{t('plan.change.summary', { count: changes.length })}</Body>
      </View>
      <ErrorAnchor plain label={err ?? ''} error={!!err}>
        <InlineError testID="plan-change-error" message={err} />
      </ErrorAnchor>
    </Screen>
  );
}
