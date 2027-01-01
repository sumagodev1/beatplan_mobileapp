import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Alert, Linking, View, type ScrollView } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, draftKey, followUpModules, repos, useApp, useOrgToday, visitFormDraftKey } from '../../../core/app';
import { formatDay, formatDistance, formatTime } from '../../../i18n';
import { visitServerFacts, visitWorkflowOf } from '../../../core/workflow/visitWorkflow';
import { actionLabel, availableActions, codeWords, label, needsComment, needsGps, stateOf, transitionFor } from '../../../core/workflow/workflow';
import { validate, visitCompleteSchema, visitMissedSchemaFor, type FieldErrors } from '../../../validation/schemas';
import { Body, Button, Card, Choice, CtaBar, ErrorView, FeatureChip, HeaderButton, LinkText, Loading, Pill, Row, Screen, ScreenHeader, SectionTitle, SyncBadge, TextField } from '../../../ui/components';
import { hasPosition } from '../../../core/map/provider';
import { NavigateButton } from '../../../ui/navigateButton';
import { useFirstError } from '../../../ui/firstError';
import { spacing, useTheme } from '../../../ui/theme';
import { useErrorText, useFieldError, useLocalQuery } from '../../../ui/hooks';
import { InlineError } from '../../../ui/authComponents';
import { useDraftAutosave } from '../../../ui/forms/draftAutosave';
import { Sheet } from '../../../ui/forms/pickers';
import { InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate, useCan, useFieldAction } from '../../../ui/permissionGate';
import { MASTER_LIST, remarkRequired } from '../../../core/masterLists';
import { canViewPlans } from '../../../core/authz';
import { isModuleEnabled } from '../../../core/modules';
import { useMasters } from '../../../ui/customers';
import { PLAN_LISTS, PlanHistoryLine, PlanSourceBadge, usePlanHistoryText } from '../../../ui/plans';
import { LocatingNotice, useLocate } from '../../../ui/locate';
import { isOwnVisit, visitPhase } from '../../../core/visitProgress';
import { checkInPlace } from '../../../core/fieldwork/checkInPlace';
import { joinedByMe } from '../../../core/fieldwork/visitWire';
import { followUpOf, MOVED_AWAY_STATES } from '../../../core/plans';
import { addDays } from '../../../core/calendar';
import { flagsOf } from '../../../core/fieldwork/flags';
import { completionWarnings, radiusRuleOf, radiusVerdict, VISIT_ACTION_MAX_DOCUMENTS, VISIT_ACTION_MAX_PHOTOS, visitRequirementsFor, withTransitionForm, type NoFixReason, type RadiusRule } from '../../../core/fieldwork/visitRequirements';
import { useVisitForm, VisitFormSection } from '../../../ui/visitForm';
import { EMPTY_FOLLOW_UP, followUpKinds, followUpResult, followUpWire, requestedFollowUp, type FollowUpDraft } from '../../../core/fieldwork/followUp';
import { FollowUpResultLine, FollowUpSection } from '../../../ui/visitFollowUp';
import { orgDayOf, orgTimeZone } from '../../../core/orgTime';
import { locationPermission } from '../../../core/location';
import { RecordFlags } from '../../../ui/recordFlags';
import type { NewFileRef } from '../../../core/fieldwork/files';
import { EvidenceStrip } from '../../../ui/fieldwork';
import { SignatureSheet } from '../../../ui/signaturePad';
import { useFrontInterval } from '../../../ui/useFrontInterval';

/**
 * Visit execution. Available actions come from the tenant's visit workflow, not from code. Check-in, complete and
 * mark-missed have their own forms; any other transition of the workflow (seed v2: cancel, request reschedule) is a
 * button named by the transition's labels (PHASE7 §11.7.4). Those never run on one tap (UI review M17): a confirmation
 * sheet says where the visit goes, with the reason field in it — required when the transition needs a comment.
 */
/** Needs the `visits` module (PHASE3_CONTRACT §4). */
export default function VisitScreenRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="visits">
      <PermissionGate capability="visits.view" title={t('visit.title')}>
        <VisitScreen />
      </PermissionGate>
    </ModuleGate>
  );
}

/** Days after the visit searched for the follow-up of moved work (the plans pull keeps about five weeks). */
const FOLLOW_UP_LISTS = [MASTER_LIST.visitPurpose, MASTER_LIST.taskCategory];
const FOLLOW_UP_DAYS = 42;

function VisitScreen() {
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const boot = useApp((s) => s.bootstrap);
  // H3a: effective visit policy from the bootstrap (minimum duration, evidence) — warned before submitting.
  const visitPolicy = useApp((s) => s.bootstrap?.policy?.visit);
  const radiusFallback = useApp((s) => s.bootstrap?.policies?.visitRadiusMeters ?? null);
  const [noFix, setNoFix] = useState<{ rule: RadiusRule; reason: NoFixReason } | null>(null);
  const visitRules = useApp((s) => s.bootstrap?.visitRules);
  const theme = useTheme();
  // PHASE4 §7: check-in / outcome need visit.record.create; without it the visit is view-only. They are field actions
  // (location disclosure first).
  const canAct = useCan('visit.execute');
  const meId = useApp((s) => s.bootstrap?.user.id ?? null);
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const followUpKindsOn = useApp((s) => followUpKinds(followUpModules(s.bootstrap)).join(','));
  const { locating, locate, skip } = useLocate();
  const plansOn = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'beat_planning') && canViewPlans(s.bootstrap));
  const fieldAction = useFieldAction();
  const errorText = useErrorText();
  const { data, loading, error: loadError, reload } = useLocalQuery(async () => {
    const visit = await repos.visits.get(id);
    const customer = visit ? await repos.customers.get(visit.customerId) : null;
    const [outcomes, reasons] = await Promise.all([repos.masters.list(MASTER_LIST.visitOutcome), repos.masters.list(MASTER_LIST.missedReason)]);
    // PHASE8 §3: the plan item behind this visit (source badge + history), when plans are on.
    const planItem = visit && plansOn ? ((await repos.plans.itemsForVisits([visit.id])).get(visit.id) ?? null) : null;
    // Simulator run: work that moved away (carried forward / rescheduled / reassigned) says where it went, when the
    // follow-up item is in the plans on the phone.
    const followUp =
      visit && planItem && MOVED_AWAY_STATES.has(planItem.state)
        ? followUpOf(planItem, (await repos.plans.overlapping(visit.plannedDate, addDays(visit.plannedDate, FOLLOW_UP_DAYS))).flatMap((p) => p.items))
        : null;
    // §11.12: server flags (EVIDENCE_MISSING / SHORT_DURATION under a FLAG policy, FOLLOW_UP_DATE_ADJUSTED …) — shown only.
    const extras = visit ? await repos.visits.extras(visit.id) : {};
    const flags = flagsOf(extras);
    const facts = visitServerFacts(extras);
    // H3a: the purpose's master metadata overrides the visit policy (photoMin, minDurationMin, signatureRequired).
    const purposeCode = typeof extras.purposeCode === 'string' ? extras.purposeCode : null;
    const purpose = purposeCode ? (await repos.masters.list(MASTER_LIST.visitPurpose)).find((m) => m.code === purposeCode) ?? null : null;
    // PHASE10 §4: my JOINT participation (joined from a team member's day) — "Leave joint visit".
    // Sim run 2 H1: the active participants decide (role JOINT alone came on every team visit).
    const joint = joinedByMe(extras as never, meId);
    const leaving = joint ? (await actions.technicalVisitOps())[id]?.action === 'leave_joint' : false;
    // P10-B2: the follow-up asked at Complete and what the server made of it (a task for this visit, a plan item).
    const asked = requestedFollowUp(extras);
    const askedResult = visit && asked
      ? followUpResult(asked, {
          synced: visit.syncStatus === 'SYNCED',
          visitId: visit.id,
          customerId: visit.customerId,
          planItemIds: planItem ? [planItem.id, planItem.sourceItemId, planItem.originItemId].filter((x): x is string => !!x) : [],
          tasks: asked.kind === 'TASK' ? (await repos.fieldRecords.list('task')).map((r) => ({ id: r.id, visitId: typeof r.record.visitId === 'string' ? r.record.visitId : null, dueAt: typeof r.record.dueAt === 'string' ? r.record.dueAt : null })) : [],
          items: asked.kind === 'VISIT' ? (await repos.plans.overlapping(asked.date, addDays(asked.date, FOLLOW_UP_DAYS))).flatMap((p) => p.items) : [],
          dayOf: (iso) => orgDayOf(zone, new Date(iso)),
        })
      : null;
    // Sim run 2 L8: a team member's customer that is not on this phone: the name the visit carries, if any.
    const carriedName = typeof extras.customerName === 'string' && extras.customerName ? extras.customerName : null;
    // Simulator round 5 H3: a completion the server refused for something added here (photos, form, minimum time …).
    const fix = visit ? await actions.refusedCompletion(visit.id) : null;
    return { visit, facts, place: checkInPlace(visit?.checkInAt, extras), customer, carriedName, fix, outcomes, reasons, planItem, followUp, flags, purposeCode, purposeMeta: (purpose?.metadata ?? null) as Record<string, unknown> | null, joint, leaving, askedResult };
  }, [id, plansOn, meId, zone]);
  // P11-M103: this visit's own workflow version (work under way stays on the one it began with)
  const wf = useMemo(() => visitWorkflowOf(boot, data?.facts), [boot, data?.facts]);
  const today = useOrgToday();
  const online = useApp((s) => s.online);
  // P10-B1: what Complete needs (policy + purpose + the completing transition's evidence.form), known before opening it.
  const needs = useMemo(() => {
    const v = data?.visit;
    if (!v || !wf) return null;
    return withTransitionForm(visitRequirementsFor(visitRules, data?.purposeCode ?? null, { policy: visitPolicy, purposeMetadata: data?.purposeMeta }), (transitionFor(wf, v.status, 'complete') ?? wf.transitions.find((x) => x.action === 'complete'))?.evidence?.form);
  }, [data, wf, visitRules, visitPolicy]);
  const formKey = needs?.form?.key ?? null;
  const formRequired = needs?.form?.required ?? false;
  const formNeed = useMemo(() => (formKey ? { key: formKey, required: formRequired } : null), [formKey, formRequired]);
  const planMasters = useMasters(PLAN_LISTS);
  const historyText = usePlanHistoryText(planMasters.labelOf);

  const [mode, setMode] = useState<'complete' | 'missed' | null>(null);
  // H3a: the duration warning is measured when the Complete form opens (render stays pure).
  const [completeOpenedAt, setCompleteOpenedAt] = useState(0);
  // Simulator H10: the duration is measured live while the form is open (a ticking clock), not frozen at opening.
  const [clock, setClock] = useState(0);
  // Simulator M11: the opened form (and any error after Submit) is scrolled into view.
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  // After a refused Submit: the first field with an error; without one, the messages at the end of the form.
  const first = useFirstError();
  const showForm = () => first.show(() => scroller.current?.scrollToEnd({ animated: true }));
  // Sim run 2 L2: opening Complete / Missed shows the START of the form (its first question), not its end; an error
  // after Submit still scrolls to the message at the end.
  const formTop = useRef<number | null>(null);
  const showFormTop = () => setTimeout(() => (formTop.current !== null ? scroller.current?.scrollTo({ y: Math.max(0, formTop.current - spacing.md), animated: true }) : undefined), 80);
  useEffect(() => {
    if (mode) showFormTop();
    else formTop.current = null;
  }, [mode]);
  useFrontInterval(() => setClock(Date.now()), 15_000, mode === 'complete');
  const openComplete = () => {
    setCompleteOpenedAt(Date.now());
    setMode('complete');
    // Review 3bcfab4 #3: a completion put back in progress left all it carried in the draft — Complete brings it back.
    void actions.loadDraft(draftKey('visit', 'complete', id)).then((d) => d && restoreDraft.current?.(d), () => undefined);
  };
  const restoreDraft = useRef<((d: NonNullable<Awaited<ReturnType<typeof actions.loadDraft>>>) => void) | null>(null);
  /** The generic workflow action waiting for confirmation (+ its reason) in the confirm sheet. */
  const [pending, setPending] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  // P10-B2: optional follow-up asked at Complete.
  const [followUp, setFollowUp] = useState<FollowUpDraft>(EMPTY_FOLLOW_UP);
  const [followUpErrors, setFollowUpErrors] = useState<Record<string, string>>({});
  const followUpMasters = useMasters(FOLLOW_UP_LISTS);
  // PHASE10 N.9: completion evidence captured on the phone (photos / signature / documents), queued with the visit.
  const [photos, setPhotos] = useState<NewFileRef[]>([]);
  const [signature, setSignature] = useState<NewFileRef | null>(null);
  const [docs, setDocs] = useState<NewFileRef[]>([]);
  const [signing, setSigning] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formErrorsShown, setFormErrorsShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fieldError = useFieldError(errors);
  // Review M5: the completion form and its evidence are autosaved while it is open (an app kill while the camera is
  // open loses nothing); reopening the visit reopens the form with what was captured.
  const dKey = draftKey('visit', 'complete', id);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const completeSnap = useMemo(
    () => (mode === 'complete' ? { values: { choice, notes, followUp }, files: [...photos, ...(signature ? [signature] : []), ...docs].map((f) => ({ ...f, slot: photos.includes(f) ? 'photo' : docs.includes(f) ? 'doc' : 'signature' })) } : null),
    [mode, choice, notes, followUp, photos, signature, docs],
  );
  const autosave = useDraftAutosave(dKey, completeSnap, draftLoaded && mode === 'complete', { auto: true });
  // Review of 29774f4: Missed is kept the same way — Navigate opens the map app, and a lock on the way back replaces
  // the whole app group; the reason and the remark typed before come back with the visit.
  const mKey = draftKey('visit', 'missed', id);
  const missedSnap = useMemo(() => (mode === 'missed' ? { values: { choice, notes }, files: [] } : null), [mode, choice, notes]);
  const missedAutosave = useDraftAutosave(mKey, missedSnap, draftLoaded && mode === 'missed', { auto: true });
  /** Puts a saved Complete draft back on screen (after an app kill, or a refused completion opened again). */
  const applyDraft = useCallback((d: Awaited<ReturnType<typeof actions.loadDraft>>) => {
    if (d) {
      const v = d.values as { choice?: string | null; notes?: string; followUp?: FollowUpDraft };
      const of = (want: string) =>
        d.files.filter((f) => (f as NewFileRef & { slot?: string }).slot === want).map((f) => {
          const { slot: _slot, ...ref } = f as NewFileRef & { slot?: string };
          return ref as NewFileRef;
        });
      setChoice(v.choice ?? null);
      setNotes(v.notes ?? '');
      setFollowUp(v.followUp ? { ...EMPTY_FOLLOW_UP, ...v.followUp } : EMPTY_FOLLOW_UP);
      setPhotos(of('photo'));
      setDocs(of('doc'));
      setSignature(of('signature')[0] ?? null);
      setCompleteOpenedAt(Date.now());
      setMode('complete');
      setDraftRestored(true);
    }
    setDraftLoaded(true);
  }, []);
  useEffect(() => {
    restoreDraft.current = applyDraft;
  }, [applyDraft]);
  useEffect(() => {
    let alive = true;
    void actions.loadDraft(dKey).then(
      async (d) => {
        if (!alive) return;
        if (d) return applyDraft(d);
        const m = await actions.loadDraft(mKey).catch(() => null);
        if (!alive) return;
        if (m) {
          const v = m.values as { choice?: string | null; notes?: string };
          setChoice(v.choice ?? null);
          setNotes(v.notes ?? '');
          setMode('missed');
        }
        setDraftLoaded(true);
      },
      () => alive && setDraftLoaded(true),
    );
    return () => {
      alive = false;
    };
  }, [dKey, mKey, applyDraft]);
  /** Simulator round 5 H3: the refused completion comes back into Complete with all it carried. */
  const reopenFix = async () => {
    if (!data?.fix) return;
    setErr(null);
    if (await actions.reopenRefusedCompletion(data.fix.operationId).catch(() => false)) applyDraft(await actions.loadDraft(dKey).catch(() => null));
  };

  /**
   * Review 3bcfab4 #3: the refused completion cannot be fixed now (a signature and the customer gone): taken back,
   * confirmed — everything entered stays in the visit's drafts; Missed and the other steps work again.
   */
  const confirmWithdraw = () => {
    const fix = data?.fix;
    if (!fix) return;
    Alert.alert(t('visit.fix.withdrawTitle'), t('visit.fix.withdrawBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('visit.fix.withdrawConfirm'),
        onPress: () => {
          void (async () => {
            setErr(null);
            const done = await actions.withdrawRefusedCompletion(fix.operationId).catch(() => false);
            if (!done) setErr(t('visit.fix.withdrawFailed'));
            reload();
          })();
        },
      },
    ]);
  };

  const vf = useVisitForm(id, formNeed, mode === 'complete', today);
  /** Review 2 #4: the person already said to complete without the saved answers of a form that cannot be shown. */
  const formDraftAsked = useRef(false);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)/beat'));
  const bare = (body: ReactNode) => (
    <Screen edges={['top']} testID="visit-screen" scroll={false} padded={false} header={<ScreenHeader title={t('visit.title')} onBack={goBack} backTestID="visit-header-back" />}>
      {body}
    </Screen>
  );
  if (loading) return bare(<Loading />);
  if (loadError) return bare(<ErrorView message={t('common.loadFailed')} onRetry={reload} action={{ title: t('common.back'), onPress: goBack, testID: 'visit-back' }} />);
  const visit = data?.visit;
  if (!visit || !wf) {
    return bare(<ErrorView message={t('visit.notFound')} action={{ title: t('common.back'), onPress: goBack, testID: 'visit-back' }} />);
  }
  const state = stateOf(wf, visit.status);
  // Review B4: a team member's visit (a manager's pull) is shown read-only: no check-in, no actions.
  const own = isOwnVisit(visit, meId);
  const canExecute = canAct && own;
  const workflowActs = availableActions(wf, visit.status);
  /** The device position for this step: "Getting location…" while waiting; skippable when the step needs no GPS. */
  const where = (action: string) => locate(needsGps(transitionFor(wf, visit.status, action)));
  /**
   * Simulator H8: check-in with the organization's radius rule. No position (refused / never asked / no fix) is never
   * skipped silently: BLOCK → no check-in, with how to fix it; FLAG → a visible warning first, then the check-in goes
   * without a position and the server records NO_FIX.
   */
  const flow = wf;
  async function checkIn(withoutLocation = false) {
    const rule = radiusRuleOf(visitPolicy, radiusFallback, data?.customer);
    const reason = noFix?.reason ?? null;
    setNoFix(null);
    if (withoutLocation) {
      await run(async () => actions.checkInVisit(visit!.id, null, reason));
      return;
    }
    const tr = transitionFor(flow, visit!.status, 'check_in');
    const loc = await locate(needsGps(tr) || !!rule, !!rule);
    if (!loc && rule) {
      const reason: NoFixReason = (await locationPermission().catch(() => 'undetermined')) === 'granted' ? 'UNAVAILABLE' : 'PERMISSION_DENIED';
      setNoFix({ rule, reason });
      return;
    }
    // Sim run 2 M1: the server's radius rule, on the phone at once (both positions are known). BLOCK: no check-in, the
    // distance and the limit said; FLAG: asked first (the server flags it).
    let verdict = loc && rule ? radiusVerdict(rule, loc, data?.customer) : null;
    // Code review 3 G: before refusing, online, the customer's newest position (moved on the web) is fetched (a short
    // wait); offline the phone's copy decides as before.
    if (verdict && !verdict.inside && rule!.action === 'BLOCK' && online && visit) {
      setBusy(true);
      const fresh = await actions.freshCustomer(visit.customerId).catch(() => null);
      setBusy(false);
      const again = fresh && loc ? radiusVerdict(rule!, loc, fresh) : null;
      if (again) verdict = again;
    }
    if (verdict && !verdict.inside) {
      const text = t('errors.field.OUT_OF_RADIUS_m', { distance: verdict.distanceM, radius: Math.round(rule!.radiusM) });
      if (rule!.action === 'BLOCK') return setErr(text);
      Alert.alert(t('visit.radius.flagTitle'), `${text} ${t('visit.radius.flagBody')}`, [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('visit.radius.checkInAnyway'), onPress: () => void run(async () => actions.checkInVisit(visit!.id, loc)) },
      ]);
      return;
    }
    await run(async () => actions.checkInVisit(visit!.id, loc));
  }
  const acts = canExecute ? workflowActs : [];
  const opts = (list: { code: string; labels: Record<string, string | undefined> }[]) => list.map((m) => ({ value: m.code, label: label(m.labels, i18n.language, m.code) }));

  /** Runs a visit action; true on success. Errors stay on screen (InlineError) and nothing navigates. */
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setMode(null);
      setChoice(null);
      setNotes('');
      return true;
    } catch (e) {
      setErr(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Confirm sheet → runs the pending workflow action (reason required when the transition needs a comment). */
  async function confirmAction() {
    if (!pending) return;
    const reason = notes.trim();
    if (needsComment(transitionFor(wf!, visit!.status, pending)) && !reason) return setErrors({ notes: { key: 'visit.commentRequired' } });
    setErrors({});
    if (await run(async () => actions.runVisitAction(visit!.id, pending, reason || null, await where(pending)))) setPending(null);
  }
  const closeConfirm = () => {
    setPending(null);
    setNotes('');
    setErrors({});
  };

  const requirements = () => needs ?? visitRequirementsFor(visitRules, data?.purposeCode ?? null, { policy: visitPolicy, purposeMetadata: data?.purposeMeta });
  // Review 3bcfab4 #7: a refused completion sent again keeps its recorded time (unless it ends now): the minimum is
  // measured at that time, as the server will.
  const fix = data?.fix ?? null;
  const warnings = (at = Math.max(completeOpenedAt, clock)) =>
    completionWarnings(requirements(), { checkInAt: visit?.checkInAt ?? null, now: fix && !fix.retimed ? fixTime(fix.at, at) : at, photos: photos.length, signature: !!signature });

  async function submit() {
    if (mode === 'complete') {
      const v = validate(visitCompleteSchema, { outcome: choice ?? '', notes });
      if (!v.ok) {
        showForm();
        return setErrors(v.errors);
      }
      // P11-C49 review (5): a draft kept by an older build may hold more files than one action carries; the server would
      // refuse the whole completion, so it is not sent until the person removed some.
      if (photos.length > VISIT_ACTION_MAX_PHOTOS || docs.length > VISIT_ACTION_MAX_DOCUMENTS) {
        showForm();
        return setErrors({ evidence: { key: 'visit.tooManyFiles', params: { photos: VISIT_ACTION_MAX_PHOTOS, documents: VISIT_ACTION_MAX_DOCUMENTS } } } as FieldErrors);
      }
      // Evidence the policy BLOCKs on is asked for here, before anything is queued (the server checks again).
      // Simulator H10: measured at the moment of Submit; the message names what blocks (time, photos, signature).
      const blocking = warnings(Date.now()).filter((w) => w.blocking);
      setClock(Date.now());
      if (blocking.length) {
        showForm();
        const shortOnly = blocking.every((w) => w.key.startsWith('visit.warn.short'));
        return setErrors({ evidence: { key: shortOnly ? 'visit.tooShort' : 'visit.evidenceMissing' } } as FieldErrors);
      }
      // P10-B1: the purpose's form — a required one that is not on the phone / not offered blocks; its engine errors
      // (required, ranges, required-if …) are shown on the fields before anything is queued.
      if (vf.opening) {
        showForm();
        return setErrors({ evidence: { key: 'visitForm.blockedLoading' } } as FieldErrors);
      }
      if (vf.blocked) {
        showForm();
        return setErrors({ evidence: { key: vf.status === 'UNAVAILABLE' ? 'visitForm.blockedUnavailable' : 'visitForm.blockedNotCached' } } as FieldErrors);
      }
      // Review 2 #4: an optional form that cannot be shown here, with answers saved earlier: they are not sent — asked
      // first; the saved answers stay on the phone either way.
      if (vf.need && vf.status !== 'READY' && !formDraftAsked.current) {
        const saved = (await actions.loadDraft(visitFormDraftKey(visit!.id, vf.need.key)).catch(() => null)) ?? (await actions.loadDraft(visitFormDraftKey(visit!.id, null)).catch(() => null));
        if (saved && Object.keys(saved.values).length) {
          Alert.alert(t('visitForm.savedNotSentTitle'), t('visitForm.savedNotSentBody'), [
            { text: t('common.cancel'), style: 'cancel' },
            {
              text: t('visitForm.completeWithout'),
              onPress: () => {
                formDraftAsked.current = true;
                void submit();
              },
            },
          ]);
          return;
        }
      }
      const formIssues = vf.errors();
      if (formIssues.length) {
        setFormErrorsShown(true);
        showForm();
        return setErrors({ evidence: { key: 'visitForm.fixErrors', params: { count: formIssues.length } } } as FieldErrors);
      }
      // P10-B2: a follow-up needs a day from today on (the server moves an earlier day; the phone asks first).
      const fu = followUpWire(followUp, today);
      setFollowUpErrors(fu.errors);
      if (Object.keys(fu.errors).length) {
        showForm();
        return setErrors({ evidence: { key: 'followUp.err.fix' } } as FieldErrors);
      }
      setErrors({});
      const form = vf.wire();
      const extras = {
        ...(form ? { form } : {}),
        ...(fu.wire ? { followUp: fu.wire } : {}),
        ...(photos.length ? { photoFileIds: photos.map((f) => f.id) } : {}),
        ...(signature ? { signatureFileId: signature.id } : {}),
        ...(docs.length ? { documentFileIds: docs.map((f) => f.id) } : {}),
      };
      const files = [...photos, ...(signature ? [signature] : []), ...docs];
      // Review 2 #17: autosave stops only once the completion is queued (a refusal here keeps the last edits saved).
      const fix = data?.fix ?? null;
      const send = fix
        ? // review 3bcfab4 #1: a new position only when it is part of what changes (GPS missing / the visit ends now)
          async () => actions.resendCompletion(fix.operationId, v.data.outcome, v.data.notes, fix.place ? await locate(fix.gps) : null, extras, files, vf.session.files)
        : async () => actions.completeVisit(visit!.id, v.data.outcome, v.data.notes, await where('complete'), extras, files, vf.session.files);
      if (await run(send)) {
        vf.session.settle();
        // an autosave that ran while the completion was queued must not bring the sent answers back
        if (form) await vf.session.discard().catch(() => undefined);
        await autosave.clear();
        goBack();
      }
    } else if (mode === 'missed') {
      // PHASE8 §3: the remark is required when the chosen reason's master metadata says so (tenant data).
      const needsRemark = (code: string) => remarkRequired(data?.reasons.find((r) => r.code === code));
      const v = validate(visitMissedSchemaFor(needsRemark), { reason: choice ?? '', notes });
      if (!v.ok) return setErrors(v.errors);
      setErrors({});
      if (await run(async () => actions.markVisitMissed(visit!.id, v.data.reason, v.data.notes, await where('mark_missed')))) {
        await missedAutosave.clear();
        goBack();
      }
    }
  }

  // PHASE7 §11.7.4: other transitions of the workflow (cancel, request reschedule …) named by their own labels.
  const STANDARD = new Set(['check_in', 'complete', 'mark_missed']);
  const otherActs = acts.filter((a) => !STANDARD.has(a));
  const nameOf = (a: string) => actionLabel(wf, a, i18n.language, visit.status) ?? t(`sync.action.${a}`, { defaultValue: label(stateOf(wf, transitionFor(wf, visit.status, a)?.to ?? '')?.labels, i18n.language, a) });
  const startAction = (a: string) =>
    fieldAction(() => {
      setPending(a);
      setNotes('');
      setErrors({});
      setErr(null);
    });
  const pendingTransition = pending ? transitionFor(wf, visit.status, pending) : null;
  const pendingRequired = needsComment(pendingTransition);
  const pendingTarget = pendingTransition ? stateOf(wf, pendingTransition.to) : undefined;
  const pendingDestructive = pendingTarget?.category === 'CANCELLED';

  // P10-B1: shown on the visit before Complete is opened.
  const needList = needs
    ? [
        ...(needs.form ? [t(needs.form.required ? 'visitForm.needForm' : 'visitForm.needFormOptional')] : []),
        ...(needs.photoMin > 0 ? [t('visitForm.needPhotos', { count: needs.photoMin })] : []),
        ...(needs.signatureRequired ? [t('visitForm.needSignature')] : []),
        ...(needs.minDurationMin ? [t('visitForm.needMinutes', { count: needs.minDurationMin })] : []),
      ]
    : [];
  const needsText = needList.length ? t('visitForm.needs', { list: needList.join(' · ') }) : null;
  const customer = data?.customer;
  // H3: closed here but not taken by the server → "waiting to sync" / "refused — action needed" (server wins).
  const phase = visitPhase(boot, { ...data!.facts, ...visit });
  const stateText = label(state?.labels, i18n.language, codeWords(visit.status));
  const statusLabel = phase === 'waiting' ? t('visit.phaseWaiting', { status: stateText }) : phase === 'refused' ? t('visit.phaseRefused') : stateText;
  // Primary action goes in the sticky CTA bar; the workflow (tenant data) decides which actions exist.
  const primary = acts.includes('check_in') ? 'check_in' : acts.includes('complete') ? 'complete' : null;
  const time = visit.completedAt ? formatTime(visit.completedAt, i18n.language) : visit.checkInAt ? formatTime(visit.checkInAt, i18n.language) : '—';
  const phone = customer?.phone;

  const footer =
    locating && !pending ? (
      <LocatingNotice state={locating} onSkip={skip} />
    ) : mode !== null ? (
      <>
        <Button testID="visit-submit" title={t('visit.submit')} loading={busy} onPress={submit} />
        <Button
          testID="visit-cancel"
          title={t('common.cancel')}
          variant="ghost"
          onPress={() => {
            const close = () => {
              if (mode === 'complete') {
                setFollowUp(EMPTY_FOLLOW_UP);
                setFollowUpErrors({});
                void autosave.clear();
                void vf.session.discard();
                setFormErrorsShown(false);
              }
              if (mode === 'missed') {
                setChoice(null);
                setNotes('');
                void missedAutosave.clear();
              }
              setMode(null);
            };
            // Review 2 #16: Cancel throws away what was filled in Complete (outcome, notes, form answers, follow-up,
            // evidence) — asked first.
            const filled = mode === 'complete' && (!!choice || !!notes.trim() || !!followUp.kind || photos.length > 0 || !!signature || docs.length > 0 || vf.filled);
            if (!filled) return close();
            // Review 3bcfab4 #8: fixing a refused completion — nothing is lost by stopping (the refused one keeps it all).
            if (mode === 'complete' && data?.fix) {
              return Alert.alert(t('visit.fix.cancelTitle'), t('visit.fix.cancelBody'), [
                { text: t('visit.keepEditing'), style: 'cancel' },
                { text: t('visit.fix.cancelConfirm'), style: 'destructive', onPress: close },
              ]);
            }
            Alert.alert(t('visit.cancelCompleteTitle'), t('visit.cancelCompleteBody'), [
              { text: t('visit.keepEditing'), style: 'cancel' },
              { text: t('visit.discardCompletion'), style: 'destructive', onPress: close },
            ]);
          }}
        />
      </>
    ) : primary === 'check_in' ? (
      <CtaBar
        testID="visit-check-in"
        icon="location"
        title={t('visit.checkIn')}
        subtitle={customer?.name ?? null}
        loading={busy}
        onPress={() => fieldAction(() => checkIn())}
      />
    ) : primary === 'complete' ? (
      <CtaBar testID="visit-complete" icon="check" title={t('visit.complete')} subtitle={customer?.name ?? null} onPress={() => fieldAction(() => openComplete())} />
    ) : undefined;

  return (
    <Screen
      testID="visit-screen"
      scrollRef={scroller}
      firstError={first}
      footer={footer}
      header={
        <ScreenHeader
          title={customer?.name ?? data?.carriedName ?? t('visit.customerNotHere')}
          subtitle={customer?.address ?? null}
          onBack={goBack}
          backTestID="visit-header-back"
          right={phone ? <HeaderButton testID="visit-call" icon="phone" label={`${t('customers.phone')}: ${phone}`} onPress={() => void Linking.openURL(`tel:${phone}`)} /> : null}
        >
          <Row style={{ flexWrap: 'wrap' }}>
            <Pill testID="visit-status" label={statusLabel} tone={phase === 'refused' ? 'danger' : phase === 'waiting' ? 'info' : 'primary'} />
            <SyncBadge status={visit.syncStatus} />
          </Row>
        </ScreenHeader>
      }
    >
      <Row style={{ gap: spacing.sm, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <FeatureChip icon="route" caption={t('visit.stop')} value={visit.sequence != null ? String(visit.sequence) : '—'} />
        <FeatureChip testID="visit-status-tile" icon="flag" caption={t('visit.status')} value={statusLabel} lines={4} />
        <FeatureChip icon="clock" caption={t('visit.time')} value={time} />
        <FeatureChip icon="cloudUpload" caption={t('visit.sync')} value={t(`status.${visit.syncStatus}`)} lines={3} />
      </Row>

      <SectionTitle title={t('visit.overview')} />
      <Card>
        {visit.checkInAt ? <Body muted>{t('visit.checkedInAt', { time: formatTime(visit.checkInAt, i18n.language) })}</Body> : null}
        {data?.place.distance ? (
          <Body testID="visit-distance" muted>{t(`visit.place.${data.place.distance.kind}`, { distance: formatDistance(data.place.distance.meters, i18n.language) })}</Body>
        ) : null}
        {data?.place.hidden ? <Body testID="visit-place-hidden" muted>{t('visit.place.hidden')}</Body> : null}
        {visit.completedAt ? <Body muted>{t('visit.completedAt', { time: formatTime(visit.completedAt, i18n.language) })}</Body> : null}
        <Body muted={!visit.notes}>{visit.notes ?? t('visit.noNotes')}</Body>
        {data?.planItem ? (
          <Row style={{ flexWrap: 'wrap' }}>
            <PlanSourceBadge item={data.planItem} testID="visit-plan-source" />
          </Row>
        ) : null}
        <PlanHistoryLine text={data?.planItem ? historyText(data.planItem) : null} testID="visit-plan-history" />
        <RecordFlags flags={data?.flags ?? []} testID="visit-flags" />
        {data?.followUp ? <PlanHistoryLine text={t(data.followUp.key, { day: formatDay(data.followUp.date, i18n.language) })} testID="visit-follow-up" /> : null}
        <FollowUpResultLine result={data?.askedResult ?? null} />
        {(acts.includes('complete') || acts.includes('check_in')) && needsText ? <Body testID="visit-needs" muted>{needsText}</Body> : null}
        {visit.syncStatus !== 'SYNCED' ? <LinkText testID="visit-sync-details" label={t('visit.syncDetails')} onPress={() => router.navigate('/(app)/(tabs)/sync')} /> : null}
        {customer && !hasPosition(customer) ? <Body testID="visit-no-location" muted>{t('customers.noLocation')}</Body> : null}
        <NavigateButton testID="visit-navigate" to={customer} />
      </Card>
      {!own && !data?.joint ? <InfoNotice testID="visit-team" title={t('visit.teamVisit')} body={t('visit.teamVisitBody')} /> : null}
      {!own && data?.joint ? (
        <View style={{ gap: spacing.sm }}>
          <InfoNotice testID="visit-joint" title={t('visit.joint.title')} body={data.leaving ? t('visit.joint.leaving') : t('visit.joint.body')} />
          {!data.leaving ? (
            <Button testID="visit-leave-joint" variant="secondary" icon="logout" title={t('visit.joint.leave')} loading={busy} onPress={() => void run(async () => actions.leaveJointVisit(visit.id, await locate(false)))} />
          ) : null}
        </View>
      ) : null}
      <InlineError testID="visit-error" message={err} />
      {noFix ? (
        <Card testID={`visit-nofix-${noFix.rule.action === 'BLOCK' ? 'block' : 'flag'}`}>
          <Body style={{ color: noFix.rule.action === 'BLOCK' ? theme.danger : theme.warning, fontWeight: '700' }}>
            {t(noFix.rule.action === 'BLOCK' ? 'visit.noFix.blockTitle' : 'visit.noFix.flagTitle')}
          </Body>
          <Body>
            {t(noFix.reason === 'PERMISSION_DENIED' ? 'visit.noFix.denied' : 'visit.noFix.unavailable')}{' '}
            {t(noFix.rule.action === 'BLOCK' ? 'visit.noFix.blockBody' : 'visit.noFix.flagBody', { radius: noFix.rule.radiusM })}
          </Body>
          <Row style={{ flexWrap: 'wrap' }}>
            <Button testID="visit-nofix-retry" variant="secondary" icon="refresh" title={t('visit.noFix.retry')} loading={busy} onPress={() => void checkIn()} />
            {noFix.reason === 'PERMISSION_DENIED' ? <Button testID="visit-nofix-settings" variant="secondary" icon="settings" title={t('visit.noFix.settings')} onPress={() => void Linking.openSettings()} /> : null}
            {noFix.rule.action === 'FLAG' ? <Button testID="visit-nofix-continue" variant="danger" title={t('visit.noFix.continue')} loading={busy} onPress={() => void checkIn(true)} /> : null}
          </Row>
        </Card>
      ) : null}

      {data?.fix && own ? (
        <Card testID="visit-fix">
          <Body style={{ color: theme.danger, fontWeight: '700' }}>{t('visit.fix.title')}</Body>
          <Body>{mode === 'complete' ? t('visit.fix.formNote') : t('visit.fix.body')}</Body>
          {data.fix.missing.map((k) => (
            <Body key={k} testID={`visit-fix-kind-${k}`} muted>
              {`• ${k === 'minimum_time' && data.fix?.minutes ? t('errors.field.MIN_DURATION_n', { minutes: data.fix.minutes.lasted, required: data.fix.minutes.required }) : t(`sync.evidence.kind.${k}`, { max: k === 'documents_too_many' ? VISIT_ACTION_MAX_DOCUMENTS : VISIT_ACTION_MAX_PHOTOS, defaultValue: t('sync.evidence.kind.other', { code: k }) })}`}
            </Body>
          ))}
          {data.fix.retimed ? <Body testID="visit-fix-ends-now">{t('visit.fix.endsNow')}</Body> : null}
          {mode === null ? <Button testID="visit-fix-open" icon="checklist" title={t('visit.fix.open')} onPress={() => fieldAction(() => void reopenFix())} /> : null}
          {mode === null ? <Button testID="visit-fix-withdraw" variant="secondary" title={t('visit.fix.withdraw')} loading={busy} onPress={() => fieldAction(() => confirmWithdraw())} /> : null}
        </Card>
      ) : null}
      {mode === null ? (
        <>
          {acts.includes('check_in') && primary !== 'check_in' ? (
            <Button testID="visit-check-in" title={t('visit.checkIn')} loading={busy} onPress={() => fieldAction(() => checkIn())} />
          ) : null}
          {acts.includes('complete') && primary !== 'complete' ? <Button testID="visit-complete" title={t('visit.complete')} onPress={() => fieldAction(() => openComplete())} /> : null}
          {acts.includes('mark_missed') ? <Button testID="visit-missed" icon="flag" title={t('visit.markMissed')} variant="secondary" onPress={() => fieldAction(() => setMode('missed'))} /> : null}
          {otherActs.map((a) => (
            <Button key={a} testID={`visit-action-${a}`} title={nameOf(a)} variant="secondary" loading={busy && pending === a} onPress={() => startAction(a)} />
          ))}
          {own && !canExecute && workflowActs.length ? <Body testID="visit-view-only" muted>{t('authz.viewOnly')}</Body> : null}
          {own && !primary && !acts.includes('mark_missed') && !otherActs.length && (canExecute || !workflowActs.length) ? <Body muted>{t('visit.noActions')}</Body> : null}
        </>
      ) : (
        <View testID="visit-form-panel" onLayout={(e) => {
          const first = formTop.current === null;
          formTop.current = e.nativeEvent.layout.y;
          if (first) showFormTop();
        }}>
        <Card>
          <Choice
            testIDPrefix={mode === 'complete' ? 'outcome' : 'reason'}
            label={mode === 'complete' ? t('visit.outcome') : t('visit.missedReason')}
            options={opts(mode === 'complete' ? data!.outcomes : data!.reasons)}
            value={choice}
            onChange={setChoice}
            error={fieldError(mode === 'complete' ? 'outcome' : 'reason')}
          />
          <TextField
            testID="visit-notes"
            label={mode === 'missed' ? (choice && remarkRequired(data?.reasons.find((r) => r.code === choice)) ? t('visit.remarkRequired') : t('visit.remarkOptional')) : t('visit.notes')}
            placeholder={t('visit.notesPlaceholder')}
            value={notes}
            onChangeText={setNotes}
            multiline
            maxLength={500}
            error={fieldError('notes')}
          />
          {mode === 'complete' ? (
            <View style={{ gap: spacing.md }}>
              {draftRestored ? <InfoNotice testID="visit-draft-restored" title={t('forms.draft.restored')} /> : null}
              <EvidenceStrip
                testID="visit-photos"
                label={t('visit.evidence.photos')}
                required={requirements().photoMin > 0}
                files={photos}
                onChange={setPhotos}
                request={{ purpose: 'VISIT_PHOTO', parentType: 'visit', parentId: visit.id }}
                sources={['camera', 'library']}
                max={VISIT_ACTION_MAX_PHOTOS}
              />
              <View style={{ gap: spacing.xs }}>
                <Body>{requirements().signatureRequired ? `${t('visit.evidence.signature')} · ${t('media.required')}` : t('visit.evidence.signature')}</Body>
                {signature ? <Body muted testID="visit-signature-done">{t('visit.evidence.signed')}</Body> : null}
                <Row>
                  <Button testID="visit-signature-sign" variant="secondary" icon="signature" title={signature ? t('signature.again') : t('signature.sign')} onPress={() => setSigning(true)} style={{ flex: 1 }} />
                  {signature ? <Button testID="visit-signature-remove" variant="ghost" title={t('media.removeShort')} onPress={() => setSignature(null)} /> : null}
                </Row>
              </View>
              <VisitFormSection state={vf} showErrors={formErrorsShown} today={today} online={online} />
              <FollowUpSection
                value={followUp}
                onChange={setFollowUp}
                kinds={followUpKindsOn ? (followUpKindsOn.split(',') as ('VISIT' | 'TASK')[]) : []}
                today={today}
                purposeOptions={followUpMasters.options(MASTER_LIST.visitPurpose)}
                categoryOptions={followUpMasters.options(MASTER_LIST.taskCategory)}
                errors={followUpErrors}
              />
              <EvidenceStrip testID="visit-docs" label={t('visit.evidence.documents')} files={docs} onChange={setDocs} request={{ purpose: 'VISIT_DOCUMENT', parentType: 'visit', parentId: visit.id }} sources={['document']} max={VISIT_ACTION_MAX_DOCUMENTS} />
              {fieldError('evidence') ? <Body testID="visit-evidence-error" style={{ color: theme.danger }}>{fieldError('evidence')}</Body> : null}
              <SignatureSheet
                visible={signing}
                title={t('visit.evidence.signature')}
                testID="visit-signature-pad"
                request={{ purpose: 'VISIT_SIGNATURE', parentType: 'visit', parentId: visit.id }}
                onClose={() => setSigning(false)}
                onDone={(f) => {
                  setSignature(f);
                  setSigning(false);
                }}
              />
            </View>
          ) : null}
          {mode === 'missed' ? <Body muted testID="visit-missed-offline">{t('visit.missedOfflineNote')}</Body> : null}
          {mode === 'complete'
            ? warnings().map((w) => (
                <Body key={w.key} testID={`visit-warn-${w.key.split('.').pop()}`} style={{ color: w.blocking ? theme.danger : theme.warning }}>
                  {t(w.key, w.params)}
                </Body>
              ))
            : null}
        </Card>
        </View>
      )}
      <Sheet
        visible={!!pending}
        title={pending ? nameOf(pending) : ''}
        onClose={closeConfirm}
        testID="visit-action-form"
        // Mobile tester: the sheet may be "Cancel visit" — its dismiss button must not also say "Cancel".
        closeLabel={t('visit.sheetClose')}
        footer={
          <Button
            testID="visit-action-submit"
            variant={pendingDestructive ? 'danger' : 'primary'}
            title={pending ? t('visit.confirmAction', { action: nameOf(pending) }) : ''}
            loading={busy}
            onPress={() => void confirmAction()}
            style={{ flexGrow: 1 }}
          />
        }
      >
        <Body testID="visit-action-confirm-body">
          {pendingTarget ? t('visit.confirmBody', { state: label(pendingTarget.labels, i18n.language, pendingTarget.code) }) : t('visit.confirmBodyPlain')}
        </Body>
        <TextField
          testID="visit-comment"
          label={pendingRequired ? t('visit.comment') : t('visit.commentOptional')}
          placeholder={t('visit.commentPlaceholder')}
          value={notes}
          onChangeText={setNotes}
          multiline
          maxLength={2000}
          error={fieldError('notes')}
        />
        <LocatingNotice state={locating} onSkip={skip} testID="visit-action-locating" />
        <InlineError testID="visit-action-error" message={err} />
      </Sheet>
    </Screen>
  );
}

/** Review 3bcfab4 #7: the recorded time of a refused completion (ms), else `fallback`. */
function fixTime(iso: string, fallback: number): number {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : fallback;
}
