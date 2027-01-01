import { TrackingStatusCard } from '../../../ui/tracking';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, engine, repos, useApp, useOrgToday, type EarlierCheckOut, type FileHeldBy } from '../../../core/app';
import { canRequestCorrection } from '../../../core/authz';
import { correctionAllowed } from '../../../core/tracking/holds';
import { isCode } from '../../../core/codes';
import { MASTER_LIST } from '../../../core/masterLists';
import { FILE_UNCONFIRMED_NOTE_AFTER, fileReasonKey } from '../../../core/fieldwork/files';
import { DEPENDENCY_REFUSED, handedOver, handedOverSeen, isHeldOp, type OutboxOperation } from '../../../core/sync/types';
import type { HandoverConflict } from '../../../core/fieldwork/handover';
import { leftDraftKindKey, leftDraftOwnerKey, type LeftDraft } from '../../../core/fieldwork/leftDrafts';
import { AsOfNotice, useCachedRead } from '../../../ui/fieldwork';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { attendanceRefused } from '../../../core/sync/dayCheckIn';
import { checkInMarkedByCorrection, correctionPrefill } from '../../../core/sync/refusals';
import { orgTimeZone, zonedParts } from '../../../core/orgTime';
import { ALERT_TABS, alreadyOnServer, canDiscard, checkInDuplicate, checkInOnServer, checkInRefusedAgain, collapseLeftScope, conflictValue, customerConflictLines, recordConflictLines, completionRefusal, correctionNeeded, customerLeftScope, leftScopeIssue, retryUseless, EVIDENCE_REQUIRED, evidenceMissing, evidenceResolvable, forbiddenText, groupOperations, hasPermissionRefusals, opTitle, SYNC_TABS as TABS, syncTabCounts, waitsForEarlierChange, type SyncTab } from '../../../ui/syncGroups';
import { Body, Button, Card, Empty, ErrorView, IconChip, Loading, Pill, Row, Screen, ScreenHeader, SyncBadge, TextField } from '../../../ui/components';
import { getLocation } from '../../../core/location';
import { useFieldAction } from '../../../ui/permissionGate';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { fieldLabelOf, parseSchema } from '../../../ui/forms/formSession';
import { WaitingComments } from '../../../ui/taskComments';
import { UnconfirmedProfileCorrection } from '../../../ui/unconfirmedProfile';
import { DatabaseResetOffer } from '../../../ui/databaseReset';
import { font, radius, shadow, spacing, TOUCH_MIN, useTheme } from '../../../ui/theme';
import { ApiError, toErrorCode } from '../../../core/api/types';
import { refusedFieldLabels } from '../../../core/api/errorText';
import { formatDate, formatDateTime, formatDay, formatTime, isSupported, LOCALE_TAG } from '../../../i18n';
import { actionLabel as transitionLabel, label, stateOf } from '../../../core/workflow/workflow';
import { useVisitWorkflow } from '../../../ui/useVisitWorkflow';
import { ENTITY_MODULE, isModuleEnabled, isSubscriptionActive } from '../../../core/modules';
import { DEPENDENCY_MISSING, DUPLICATE_SUSPECTED, MODULE_NOT_ENABLED, SUBSCRIPTION_EXPIRED } from '../../../core/sync/syncEngine';
import { HeldNotice, InfoNotice, useModuleName } from '../../../ui/moduleGate';
import { candidatesFromDetails } from '../../../core/customers/duplicates';
import { DuplicateSheet, useMasters, type DuplicateChoice } from '../../../ui/customers';
import { breakRefusalReason, closedDayOp, earlyCheckOut } from '../../../core/fieldwork/breaks';
import { ClosedDayNotice } from '../../../ui/attendanceBreaks';
import { latinDigits } from '../../../core/digits';
import { VISIT_ACTION_MAX_DOCUMENTS, VISIT_ACTION_MAX_PHOTOS } from '../../../core/fieldwork/visitRequirements';

/** Support code under a refused item: small, with a 1.5 line height so Devanagari is not clipped. */
const ERROR_CODE_STYLE = { fontSize: font.xs, lineHeight: font.xs * 1.5 };
const EMPTY_KEY: Record<SyncTab, string> = { queue: 'sync.emptyQueue', conflicts: 'sync.emptyConflicts', failed: 'sync.emptyFailed', hold: 'sync.emptyHold' };

/**
 * Sync centre: queue, conflicts (Conflict Manager), issues (retry) and work on hold. Nothing is ever silently
 * dropped. "On hold" = kept until the organization turns a feature / the subscription back on: a neutral group,
 * never red, not an issue of the user (M-M1).
 */
export default function SyncCentre() {
  // PHASE10 §1.2 #30: the GPS buffer row (samples waiting, last sent) when tracking is part of the job.
  const gpsOn = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'gps_tracking') && s.trackingConfig !== null);
  const { t, i18n } = useTranslation();
  const { online, syncing, lastSyncAt } = useApp();
  const errorText = useErrorText();
  const theme = useTheme();
  // Phase 11 B1: a screen may open a tab directly (`tab` param, `at` = each request: "Open Sync › Issues" from Attendance)
  const askedParams = useLocalSearchParams<{ tab?: string; at?: string }>();
  const askedTab = (TABS as readonly string[]).includes(askedParams.tab ?? '') ? (askedParams.tab as SyncTab) : null;
  const ask = askedTab ? `${askedTab}:${askedParams.at ?? ''}` : null;
  const [tab, setTab] = useState<SyncTab>(askedTab ?? 'queue');
  const [seenAsk, setSeenAsk] = useState(ask);
  if (ask !== seenAsk) {
    setSeenAsk(ask);
    if (askedTab) setTab(askedTab);
  }
  const { data, error: loadError, reload } = useLocalQuery(() => engine.listOperations());
  const ops = data ?? [];
  // Code review re-check P1: a visit action waiting for a check-in still on the phone says which one.
  const waitKey = ops.filter((o) => o.status === 'QUEUED' || (o.entity === 'attendance' && o.op === 'CREATE')).map((o) => `${o.operationId}:${o.status}`).join('|');
  const checkInWaits = useLocalQuery(() => actions.checkInWaits(ops), [waitKey]);
  // Simulator round 6 R2: refused changes that only wait for a day's correction (they go by themselves once approved).
  const failedKey = ops.filter((o) => o.status === 'FAILED').map((o) => `${o.operationId}:${o.updatedAt}`).join('|');
  const dataVersion = useApp((s) => s.dataVersion);
  const corrWaits = useLocalQuery(() => actions.correctionWaits(ops), [failedKey, dataVersion]);
  // A customer edit carries only the changed fields: its card is titled with the name stored on the phone. A visit
  // card is titled with its outlet's name (simulator run L3): from the payload's customerId, else the stored visit.
  const recordKeys = [...new Set(ops.filter((o) => o.entity === 'customer' || o.entity === 'visit').map((o) => `${o.entity}:${o.entityId}:${String((o.payload as { customerId?: unknown }).customerId ?? '')}`))].sort().join('|');
  const names = useLocalQuery(async () => {
    const keys = recordKeys ? recordKeys.split('|').map((k) => k.split(':') as [string, string, string]) : [];
    const customerOf = new Map<string, string>();
    for (const [entity, id, customerId] of keys) {
      if (entity === 'customer') customerOf.set(id, id);
      else if (customerId) customerOf.set(id, customerId);
      else {
        const v = await repos.visits.get(id);
        if (v?.customerId) customerOf.set(id, v.customerId);
      }
    }
    const byId = new Map((await repos.customers.byIds([...new Set(customerOf.values())])).map((c) => [c.id, c.name] as const));
    return new Map([...customerOf].flatMap(([rec, cid]) => (byId.has(cid) ? [[rec, byId.get(cid)!] as const] : [])));
  }, [recordKeys]);
  const grouped = groupOperations(ops);
  // Simulator round 3: one issue per customer that left the list, whatever the number of its waiting edits.
  const leftScopeGroups = collapseLeftScope(grouped.failed);
  const lists = { ...grouped, failed: leftScopeGroups.shown };
  const shown = lists[tab];
  // Derived from the same list shown below so the summary and the list can never disagree.
  // PHASE10 §11.9.3: task comments have their own queue; they are unsent work too.
  const comments = useLocalQuery(() => actions.queuedComments());
  const droppedDrafts = useApp((s) => s.droppedDrafts);
  const closedObsolete = useApp((s) => s.closedObsolete);
  const otherPerson = useApp((s) => s.otherPersonAtServer);
  const fileCounts = useApp((s) => s.fileCounts);
  const counts = syncTabCounts(lists, fileCounts, comments.data ?? []);
  const allSynced = !syncing && data !== null && !comments.data?.length && TABS.every((k) => counts[k] === 0);

  const header = (
    <ScreenHeader menu title={t('sync.title')} subtitle={lastSyncAt ? t('sync.lastSync', { time: formatDateTime(lastSyncAt, i18n.language) }) : t('sync.never')}>
      <Row style={{ gap: spacing.sm, alignItems: 'stretch' }}>
        {TABS.map((k) => (
          <StatOnHero key={k} testID={`sync-stat-${k}`} value={counts[k]} label={t(`sync.tab.${k}`)} alert={ALERT_TABS.has(k) && counts[k] > 0} />
        ))}
      </Row>
    </ScreenHeader>
  );

  return (
    <Screen testID="sync-screen" header={header}>
      <DatabaseResetOffer />
      {otherPerson ? <InfoNotice testID="sync-other-person" title={t('sync.otherPerson')} body={t('sync.otherPersonBody', { action: t('sync.syncNow') })} /> : null}
      <Button testID="sync-now" icon="sync" title={syncing ? t('sync.syncing') : t('sync.syncNow')} loading={syncing} disabled={!online} onPress={() => actions.syncNow(true)} />
      {allSynced ? (
        <Card>
          <Row style={{ gap: spacing.md }}>
            <IconChip name="check" tone="success" size={40} />
            <Body testID="all-synced" style={{ flex: 1, fontWeight: '700' }}>{t('sync.allSynced')}</Body>
          </Row>
        </Card>
      ) : null}
      {/* 2 × 2 grid: four labels never have to share one row, so Hindi / Marathi labels fit (M-L5). */}
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, backgroundColor: theme.surface, borderRadius: radius.lg, padding: spacing.xs, ...shadow(theme) }}>
        {TABS.map((k) => {
          const selected = tab === k;
          const count = counts[k];
          const name = t(`sync.tab.${k}`);
          // Red only for what the user can act on; queue and on-hold are neutral.
          const alert = count > 0 && ALERT_TABS.has(k);
          const info = count > 0 && k === 'hold';
          return (
            <Pressable
              key={k}
              testID={`sync-tab-${k}`}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={t('sync.tabLabel', { name, count })}
              onPress={() => setTab(k)}
              style={{
                flexBasis: '48%', flexGrow: 1, minHeight: TOUCH_MIN, borderRadius: radius.md, paddingHorizontal: spacing.sm,
                alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: spacing.xs,
                backgroundColor: selected ? theme.hero : 'transparent',
              }}
            >
              <Text numberOfLines={2} maxFontSizeMultiplier={1.4} style={{ flexShrink: 1, fontSize: font.sm, textAlign: 'center', fontWeight: selected ? '700' : '600', color: selected ? theme.onHero : theme.textMuted }}>
                {name}
              </Text>
              <View style={{ minWidth: 22, paddingHorizontal: 6, borderRadius: radius.pill, backgroundColor: alert ? theme.danger : info && !selected ? theme.infoBg : selected ? theme.heroButton : theme.primaryBg }}>
                <Text testID={`sync-tab-${k}-count`} maxFontSizeMultiplier={1.4} style={{ fontSize: font.xs, fontWeight: '800', textAlign: 'center', color: alert ? theme.onDanger : info && !selected ? theme.info : selected ? theme.onHero : theme.primaryText }}>
                  {count}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <FilesCard />
      <HandoverConflictsCard />
      <WaitingComments comments={comments.data ?? []} />
      <UnconfirmedProfileCorrection />
      {droppedDrafts > 0 ? (
        <Card testID="sync-drafts-dropped">
          <InfoNotice testID="sync-drafts-dropped-notice" title={t('sync.draftsDropped', { count: droppedDrafts })} body={t('sync.draftsDroppedBody')} />
          <Button testID="sync-drafts-dropped-ok" variant="ghost" title={t('sync.draftsDroppedOk')} onPress={() => useApp.setState({ droppedDrafts: 0 })} />
        </Card>
      ) : null}
      {closedObsolete > 0 ? (
        <Card testID="sync-obsolete">
          <InfoNotice testID="sync-obsolete-notice" title={t('sync.obsoleteClosed', { count: closedObsolete })} body={t('sync.obsoleteClosedBody')} />
          <Button testID="sync-obsolete-ok" variant="ghost" title={t('sync.draftsDroppedOk')} onPress={() => useApp.setState({ closedObsolete: 0 })} />
        </Card>
      ) : null}
      {gpsOn ? <TrackingStatusCard testID="sync-gps" showSend /> : null}
      {loadError ? <ErrorView message={t('common.loadFailed')} onRetry={reload} /> : null}
      {data === null && !loadError ? <Loading variant="list" count={3} /> : null}
      {tab === 'hold' && lists.hold.length > 0 ? <HeldNotice heldModules={lists.hold.map((o) => ENTITY_MODULE[o.entity])} /> : null}
      {tab === 'failed' && hasPermissionRefusals(lists.failed) ? (
        <Card testID="sync-ask-admin">
          <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
            <IconChip name="info" size={36} />
            <Body style={{ flex: 1 }}>{t('sync.askAdmin')}</Body>
          </Row>
        </Card>
      ) : null}
      {data !== null && shown.length === 0 ? <Empty icon={tab === 'failed' || tab === 'hold' ? 'info' : 'check'} message={t(EMPTY_KEY[tab])} /> : null}
      {shown.map((op) => (
        <OpCard
          key={op.operationId}
          op={op}
          recordName={names.data?.get(op.entityId) ?? null}
          waiting={waitsForEarlierChange(op, ops)}
          waitsForCheckIn={checkInWaits.data?.[op.operationId] ?? null}
          laterEdits={laterEditsOf(op, ops)}
          sameCustomer={leftScopeGroups.also.get(op.operationId) ?? []}
          dependents={dependentsCount(op, ops)}
          head={headOf(op, ops)}
          dayCheckOut={dayCheckOutOf(op.entity === 'attendance' && op.op === 'CREATE' ? op : headOf(op, ops), ops)}
          waitsForCorrection={corrWaits.data?.waits[op.operationId] ?? null}
          appliedDate={corrWaits.data?.applied[op.operationId] ?? null}
          settledIds={corrWaits.data?.settled ?? NONE}
          correctedDates={corrWaits.data?.corrected ?? NONE}
          keepsCheckOutIds={corrWaits.data?.keepsCheckOut ?? NONE}
          earlierCheckOuts={corrWaits.data?.earlier ?? NO_EARLIER}
          statesLoaded={corrWaits.data != null}
          errorText={(c, details) => errorText(new ApiError(toErrorCode(c), '', false, details))}
        />
      ))}
    </Screen>
  );
}

/** The change a DEPENDENCY_REFUSED one waited on (null: none, or not on this phone). */
function headOf(op: OutboxOperation, ops: readonly OutboxOperation[]): OutboxOperation | null {
  if (op.lastErrorCode !== DEPENDENCY_REFUSED) return null;
  const id = (op.lastErrorDetails as { dependsOn?: unknown } | null)?.dependsOn ?? op.dependsOn;
  return ops.find((o) => o.operationId === id) ?? null;
}

/** Simulator re-test (1): unsent changes that wait (through dependsOn) on this one — removed together with it. */
function dependentsCount(op: OutboxOperation, ops: readonly OutboxOperation[]): number {
  const ids = new Set([op.operationId]);
  let n = 0;
  for (let grew = true; grew; ) {
    grew = false;
    for (const o of ops) {
      if (o.dependsOn && ids.has(o.dependsOn) && !ids.has(o.operationId) && o.status !== 'SYNCED') {
        ids.add(o.operationId);
        n++;
        grew = true;
      }
    }
  }
  return n;
}

/** Review M1: unsent later changes of the same local record (discarded if the user picks "use existing"). */
function laterEditsOf(op: OutboxOperation, ops: readonly OutboxOperation[]): number {
  if (op.lastErrorCode !== DUPLICATE_SUSPECTED) return 0;
  return ops.filter((o) => o.entityId === op.entityId && o.seq > op.seq && o.status !== 'SYNCED').length;
}

/**
 * What a change carried, for the "remove from phone" confirmation (simulator run L2): readable field names
 * (sync.field.*), dates / times in the organization's format, codes by their label; ids, coordinates, nested data and
 * technical fields without a name are left out.
 */
const SUMMARY_SKIP = /(Id|Ids|Lat|Lng)$|^(id|lat|lng|accuracyM|isMock|version|duplicateOverride|customData)$/;
function payloadSummary(payload: Record<string, unknown>, t: (k: string, o?: Record<string, unknown>) => string, lang: string, has: (k: string) => boolean, codeLabel: (field: string, code: string) => string | null): string {
  return Object.entries(payload)
    .filter(([k, v]) => v !== null && v !== undefined && v !== '' && typeof v !== 'object' && !SUMMARY_SKIP.test(k) && has(`sync.field.${k}`))
    .slice(0, 8)
    .map(([k, v]) => {
      const name = t(`sync.field.${k}`);
      const text = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
        ? formatDate(v, lang)
        : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)
          ? formatDateTime(v, lang)
          : typeof v === 'boolean'
            ? t(v ? 'common.yes' : 'common.no')
            : codeLabel(k, String(v));
      return text ? `${name}: ${text.slice(0, 60)}` : null;
    })
    .filter(Boolean)
    .join('\n');
}

/** Payload fields that hold a master code → the list with its labels. */
const CODE_FIELDS: Record<string, string> = {
  missedReason: MASTER_LIST.missedReason, outcome: MASTER_LIST.visitOutcome, workTypeCode: MASTER_LIST.workType, typeCode: MASTER_LIST.leaveType,
};
const CODE_LISTS = [...Object.values(CODE_FIELDS), MASTER_LIST.attendanceCorrectionReason];

/**
 * Code review H1 #5: a check-in refused because the day was marked present by a correction without times. It is the
 * only copy of the person's times (no Remove, no Retry): they go into a correction request, filled in from the phone.
 */
/** Review of f098e13 (4): the day the server has came with an approved request with times, else from elsewhere. */
const APPLIED_KEYS = {
  checkIn: ['sync.correctionApplied', 'sync.serverHasDay'],
  checkOut: ['sync.correctionAppliedCheckOut', 'sync.serverHasDayCheckOut'],
  change: ['sync.correctionAppliedDayChange', 'sync.serverHasDayChange'],
} as const;
const appliedKey = (kind: keyof typeof APPLIED_KEYS, date: string, corrected: readonly string[]) => APPLIED_KEYS[kind][corrected.includes(date) ? 0 : 1];
/**
 * Round 7 S2: `op` = the refused check-in; `change` = this card's own change of that day when it is not the check-in
 * (a check-out, a break, field work); `checkOut` = the day's real check-out still on this phone. Only that one gives a
 * check-out time — to the text, the filled-in request and its exact time — whichever card of the day opens the request.
 */
function MarkedByCorrection({ op, change = null, checkOut = null, settled = NONE, corrected = NONE, earlier = null }: {
  op: OutboxOperation; change?: OutboxOperation | null; checkOut?: OutboxOperation | null; settled?: readonly string[]; corrected?: readonly string[]; earlier?: EarlierCheckOut | null;
}) {
  const { t, i18n } = useTranslation();
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const me = useApp((s) => s.bootstrap?.user.id ?? null);
  const date = String((op.lastErrorDetails as { date?: unknown } | null)?.date ?? op.payload.date ?? '');
  const day = useLocalQuery(async () => (date ? repos.attendance.forDate(date, me) : null), [op.operationId, date]);
  // Simulator round 5 M1: the check-out card carries its own time (the only copy of it) into the same request.
  const outAt = checkOut ? checkOutTimeOf(checkOut) : !change && day.data && day.data.id === op.entityId ? day.data.checkOutAt : null;
  const cardIsCheckOut = !!change && isRealCheckOut(change);
  const prefill = correctionPrefill(op, outAt ?? null, (iso) => zonedParts(iso, zone)?.time ?? null);
  // Simulator round 5 L3: a correction of that day already asked for is said, and not asked for twice.
  const waiting = useLocalQuery(async () => (date ? actions.correctionWaitingFor(date) : null), [op.operationId, date, change?.operationId]);
  // Simulator round 6 L2: a request shown as waiting is read again when the card opens (online), so a decision shows.
  const pendingNow = waiting.data === 'PENDING';
  const reloadWaiting = waiting.reload;
  // Phase 11 (rounds 7 and 8): also after each sync and when the person comes back to the screen — a card already
  // shown reads the list again, so a decision shows without switching tabs
  const lastSyncAt = useApp((s) => s.lastSyncAt);
  const [focusedAt, setFocusedAt] = useState(0);
  useFocusEffect(useCallback(() => setFocusedAt(Date.now()), []));
  useEffect(() => {
    if (!pendingNow) return;
    let alive = true;
    void actions.refreshCorrections().then(() => alive && reloadWaiting());
    return () => {
      alive = false;
    };
  }, [pendingNow, reloadWaiting, lastSyncAt, focusedAt]);
  // Review of f098e13 (5): after a rejection, "ask again" only while a new request is allowed.
  const today = useOrgToday();
  const open = useApp((s) => canRequestCorrection(s.bootstrap) && correctionAllowed(date, today, (s.bootstrap?.policy?.attendance as { correctionWindowDays?: unknown } | undefined)?.correctionWindowDays));
  const when = formatDate(date, i18n.language);
  // Simulator round 6 R2: the server has the day with what this card held (review of f098e13: also its check-out).
  if (settled.includes(op.operationId)) {
    return (
      <>
        <Body testID="op-correction-applied">{t(appliedKey(!change ? 'checkIn' : cardIsCheckOut ? 'checkOut' : 'change', date, corrected), { date: when })}</Body>
        <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: change ? DEPENDENCY_REFUSED : op.lastErrorCode })}</Body>
      </>
    );
  }
  return (
    <>
      {change && !cardIsCheckOut ? (
        // Round 7 S2: a break / field work held on the check-in has no check-out time of its own
        <Body testID="op-day-change-held">{t(checkInMarkedByCorrection(op) ? 'sync.dayChangeMarkedByCorrection' : earlier ? 'sync.dayChangeServerHasCheckOut' : 'sync.dayChangeNotOnServer', { date: when })}</Body>
      ) : change && earlier ? (
        // Review of f1b789d: the server's day has an earlier check-out than this phone's — both said, the person chooses
        <>
          <Body testID="op-server-has-earlier-check-out">{t('sync.serverHasEarlierCheckOut', { date: when, serverTime: timeOnDay(earlier.serverOut, date, zone, i18n.language), phoneTime: timeOnDay(earlier.phoneOut, date, zone, i18n.language) })}</Body>
          {/* Second review (6): a visit step waits on the same check-in — decided first, nothing here removes it */}
          {earlier.othersWait ? <Body testID="op-earlier-check-out-others-wait" muted>{t('sync.earlierCheckOutOthersWait')}</Body> : null}
        </>
      ) : change && !checkInMarkedByCorrection(op) ? (
        // Review of f098e13 (blocker): the server has the day without this check-out (a request with the check-in only)
        <Body testID="op-check-out-not-on-server">{t(outAt ? 'sync.checkOutNotOnServer' : 'sync.checkOutNotOnServerNoTime', { date: when, time: outAt ? formatTime(outAt, i18n.language) : '' })}</Body>
      ) : change ? (
        <Body testID="op-check-out-marked-by-correction">
          {outAt ? t('sync.checkOutMarkedByCorrection', { date: when, time: formatTime(outAt, i18n.language) }) : t('sync.checkOutMarkedByCorrectionNoTime', { date: when })}
        </Body>
      ) : (
        <Body testID="op-check-in-marked-by-correction">{t('sync.checkInMarkedByCorrection', { date: when })}</Body>
      )}
      {waiting.data === 'REJECTED' ? <Body testID="op-correction-rejected" muted>{t(open ? 'sync.correctionRejected' : 'sync.correctionRejectedClosed', { date: when })}</Body> : null}
      {waiting.data === 'REJECTED' && !open ? <Body testID="op-correction-closed-help" muted>{t('sync.correctionClosedHelp', { date: when })}</Body> : null}
      {waiting.data === 'SENDING' || waiting.data === 'PENDING' ? (
        <Body testID="op-correction-waiting" muted>{t(waiting.data === 'SENDING' ? 'sync.correctionWaitingSend' : 'sync.correctionWaiting', { date: when })}</Body>
      ) : prefill && !waiting.loading && !(waiting.data === 'REJECTED' && !open) ? (
        <Button
          testID="op-request-correction"
          icon="attendance"
          variant="secondary"
          title={t('sync.requestCorrection')}
          onPress={() =>
            router.push({
              pathname: '/(app)/attendance/correction/new',
              // Simulator round 6 L1: the phone's exact times go too (seconds), used when the person keeps those minutes.
              params: {
                date: prefill.date, kind: prefill.kind,
                ...(prefill.in ? { in: prefill.in, ...(typeof op.payload.checkInAt === 'string' ? { inAt: op.payload.checkInAt } : {}) } : {}),
                ...(prefill.out ? { out: prefill.out, ...(outAt ? { outAt } : {}) } : {}),
              },
            })
          }
        />
      ) : null}
      {change && cardIsCheckOut && earlier && !earlier.othersWait ? <KeepServerCheckOut checkIn={op} earlier={earlier} date={when} day={date} /> : null}
      <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: change ? `${DEPENDENCY_REFUSED} · ${String((op.lastErrorDetails as { reason?: unknown } | null)?.reason ?? op.lastErrorCode)}` : op.lastErrorCode })}</Body>
    </>
  );
}
/** Simulator round 5 L1: the screen of the record a refused change belongs to (null = none on the phone). */
function recordLink(op: OutboxOperation, entityKey: string | null): { pathname: string; params: Record<string, string> } | null {
  if (op.entity === 'entity_record') return entityKey ? { pathname: '/(app)/records/[entity]/edit', params: { entity: entityKey, id: op.entityId } } : null;
  if (op.entity === 'customer') return { pathname: '/(app)/customer/[id]', params: { id: op.entityId } };
  if (op.entity === 'visit') return { pathname: '/(app)/visit/[id]', params: { id: op.entityId } };
  if (op.entity === 'task') return { pathname: '/(app)/tasks/[id]', params: { id: op.entityId } };
  if (op.entity === 'expense_claim') return { pathname: '/(app)/expenses/[id]', params: { id: op.entityId } };
  return null;
}
/** The time of a queued check-out: what the phone recorded (its local change), else when it was made. */
/**
 * Review of f1b789d: "Keep <server time> and remove this one" — asks first, naming both times again; the action reads
 * the server's day again and removes nothing when it changed in the meantime.
 */
function KeepServerCheckOut({ checkIn, earlier, date, day }: { checkIn: OutboxOperation; earlier: EarlierCheckOut; date: string; day: string }) {
  const { t, i18n } = useTranslation();
  const online = useApp((s) => s.online);
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const [busy, setBusy] = useState(false);
  const times = { date, serverTime: timeOnDay(earlier.serverOut, day, zone, i18n.language), phoneTime: timeOnDay(earlier.phoneOut, day, zone, i18n.language) };
  const keep = async () => {
    setBusy(true);
    try {
      const outcome = await actions.keepServerCheckOut(checkIn.operationId, earlier);
      // Phase 11: a second dialog (another card of the same day) after the first removed it says so
      if (outcome === 'GONE') Alert.alert(t('sync.keepServerCheckOutTitle'), t('sync.keepServerCheckOutGone', { date }));
      else if (outcome === 'CHANGED') Alert.alert(t('sync.keepServerCheckOutTitle'), t('sync.keepServerCheckOutChanged', { date }));
    } catch {
      // offline, or the server's day could not be read again: nothing was removed (never the error's own text)
      Alert.alert(t('sync.keepServerCheckOutTitle'), t('sync.keepServerCheckOutNotRead', { date }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      testID="op-keep-server-check-out"
      icon="trash"
      variant="secondary"
      title={t('sync.keepServerCheckOut', times)}
      loading={busy}
      disabled={busy || !online}
      onPress={() =>
        Alert.alert(t('sync.keepServerCheckOutTitle'), t('sync.keepServerCheckOutBody', times), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('sync.keepServerCheckOutConfirm', times), style: 'destructive', onPress: () => void keep() },
        ])
      }
    />
  );
}
/**
 * Phase 11 B2 (round 9): a check-out refused for another reason (a simulated position, offline not allowed, …) is the
 * only copy of that time: its card offers the correction request with it (Attendance says it can be asked for here).
 */
function RefusedCheckOutCorrection({ op }: { op: OutboxOperation }) {
  const { t, i18n } = useTranslation();
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const today = useOrgToday();
  const day = useLocalQuery(async () => (await repos.attendance.byId(op.entityId)) ?? null, [op.operationId]);
  const date = day.data?.date ?? null;
  const open = useApp((s) => !!date && canRequestCorrection(s.bootstrap) && correctionAllowed(date, today, (s.bootstrap?.policy?.attendance as { correctionWindowDays?: unknown } | undefined)?.correctionWindowDays));
  const outAt = checkOutTimeOf(op);
  // a request of that day already asked for is said, and not asked for twice; review of 7eb7d14 (8): a rejected one is
  // said too, with the reason given
  const asked = useLocalQuery(async () => (date ? actions.checkOutCorrectionFor(date) : null), [op.operationId, date]);
  if (!date || !outAt || asked.loading) return null;
  const when = formatDate(date, i18n.language);
  const state = asked.data?.state ?? null;
  if (state === 'SENDING' || state === 'PENDING') {
    return <Body testID="op-correction-waiting" muted>{t(state === 'SENDING' ? 'sync.correctionWaitingSend' : 'sync.correctionWaiting', { date: when })}</Body>;
  }
  const rejected = state === 'REJECTED' ? (
    <>
      <Body testID="op-correction-rejected" muted>{t(open ? 'sync.checkOutCorrectionRejected' : 'sync.checkOutCorrectionRejectedClosed', { date: when })}</Body>
      {asked.data?.comment ? (
        <Body testID="op-correction-reason" muted>{asked.data.by ? t('sync.correctionReasonBy', { name: asked.data.by, comment: asked.data.comment }) : t('sync.correctionReason', { comment: asked.data.comment })}</Body>
      ) : null}
    </>
  ) : null;
  // the old dead end: no request can be asked for any more — who can still put the day right
  if (!open) {
    return (
      <>
        {rejected}
        <Body testID="op-correction-closed-help" muted>{t('sync.correctionClosedHelp', { date: when })}</Body>
      </>
    );
  }
  return (
    <>
      {rejected}
      <Button
        testID="op-request-correction"
        icon="attendance"
        variant="secondary"
        title={t('sync.requestCorrection')}
        onPress={() =>
          router.push({
            pathname: '/(app)/attendance/correction/new',
            // the server has the day's check-in (else this card would wait on it): only the check-out is asked for
            params: { date, kind: 'MISSED_CHECK_OUT', out: zonedParts(outAt, zone)?.time ?? '', outAt },
          })
        }
      />
    </>
  );
}
/**
 * A change that waits for its day's correction. Simulator round 7 (3): after that correction was rejected it no longer
 * says "nothing to do here" — it says the rejection and where to ask again.
 */
function WaitsForCorrectionText({ op, wait }: { op: OutboxOperation; wait: { date: string; kind: 'GOES' | 'DAY' } }) {
  const { t, i18n } = useTranslation();
  const lastSyncAt = useApp((s) => s.lastSyncAt);
  const state = useLocalQuery(async () => actions.correctionWaitingFor(wait.date), [op.operationId, wait.date, lastSyncAt]);
  const rejected = state.data === 'REJECTED';
  const goes = wait.kind === 'GOES';
  const key = goes ? (rejected ? 'sync.waitsForCorrectionRejected' : 'sync.waitsForCorrection') : rejected ? 'sync.dayWaitsForCorrectionRejected' : 'sync.dayWaitsForCorrection';
  return (
    <Body testID={`${goes ? 'op-waits-for-correction' : 'op-day-waits-for-correction'}${rejected ? '-rejected' : ''}`}>
      {t(key, { date: formatDate(wait.date, i18n.language) })}
    </Body>
  );
}
/**
 * Phase 11 (night shift): a check-out time on a card says its date too when it is not on the day's own date (a night
 * shift's check-out after midnight, or the server's on the day before).
 */
function timeOnDay(iso: string, date: string, zone: string, lang: string): string {
  return date && zonedParts(iso, zone)?.date !== date ? formatDateTime(iso, lang) : formatTime(iso, lang);
}
/** Round 7 S2: a check-out — never a break or field work, whose times are not check-out times. */
function isRealCheckOut(o: OutboxOperation): boolean {
  return o.entity === 'attendance' && o.op !== 'CREATE' && o.payload.checkOut === true;
}
/** The day's real check-out still on this phone, for its refused check-in (`checkIn` null: none). */
function dayCheckOutOf(checkIn: OutboxOperation | null, ops: readonly OutboxOperation[]): OutboxOperation | null {
  if (!checkIn || checkIn.entity !== 'attendance' || checkIn.op !== 'CREATE') return null;
  return ops.find((o) => o.entityId === checkIn.entityId && o.status !== 'SYNCED' && isRealCheckOut(o)) ?? null;
}
function checkOutTimeOf(op: OutboxOperation): string | null {
  const at = op.localChange?.checkOutAt;
  return typeof at === 'string' && at ? at : op.clientTime || null;
}

const NONE: readonly string[] = [];
const NO_EARLIER: Readonly<Record<string, EarlierCheckOut>> = {};
function OpCard({ op, recordName, waiting, waitsForCheckIn = null, laterEdits, dependents = 0, sameCustomer = [], head = null, dayCheckOut = null, waitsForCorrection = null, appliedDate = null, settledIds = NONE, correctedDates = NONE, keepsCheckOutIds = NONE, earlierCheckOuts = NO_EARLIER, statesLoaded = true, errorText }: {
  op: OutboxOperation; recordName: string | null; waiting: boolean; waitsForCheckIn?: { date: string | null } | null; laterEdits: number; dependents?: number; sameCustomer?: readonly OutboxOperation[];
  head?: OutboxOperation | null; dayCheckOut?: OutboxOperation | null; waitsForCorrection?: { date: string; kind: 'GOES' | 'DAY' } | null; appliedDate?: string | null; settledIds?: readonly string[]; correctedDates?: readonly string[]; keepsCheckOutIds?: readonly string[]; earlierCheckOuts?: Readonly<Record<string, EarlierCheckOut>>; statesLoaded?: boolean; errorText: (code: string, details?: unknown) => string;
}) {
  const { t, i18n } = useTranslation();
  const wf = useVisitWorkflow(op.entity === 'visit' ? op.entityId : null);
  const taskWf = useApp((s) => s.bootstrap?.workflows.task);
  const claimWf = useApp((s) => s.bootstrap?.workflows.expense_claim);
  const modules = useApp((s) => s.bootstrap?.modules);
  const subscriptionActive = useApp((s) => isSubscriptionActive(s.bootstrap));
  const moduleName = useModuleName();
  // On hold because the organization switched the module / subscription off (PHASE3_CONTRACT §4, decision (a)):
  // not an error of the user; it is sent automatically (same operationId) once it is back on.
  const held = isHeldOp(op);
  const waitingForModule = held && op.lastErrorCode === MODULE_NOT_ENABLED;
  const waitingForSubscription = held && op.lastErrorCode === SUBSCRIPTION_EXPIRED;
  const moduleKey = ENTITY_MODULE[op.entity];
  const stillOff = held && (!subscriptionActive || !isModuleEnabled(modules, moduleKey));
  // PHASE4: refused for authorization — readable reason, the permission / reason for support, stays under Issues.
  const forbidden = forbiddenText(op);
  // PHASE7 §4: the server suspects a duplicate customer — the user decides (use existing / create with a reason).
  const duplicate = op.status === 'FAILED' && op.lastErrorCode === DUPLICATE_SUSPECTED;
  const candidates = duplicate ? candidatesFromDetails(op.lastErrorDetails) : [];
  const [dupOpen, setDupOpen] = useState(false);
  const [dupBusy, setDupBusy] = useState(false);
  const chooseDuplicate = async (choice: DuplicateChoice) => {
    setDupOpen(false);
    setDupBusy(true);
    try {
      await actions.resolveCustomerDuplicate(op.operationId, choice);
    } finally {
      setDupBusy(false);
    }
  };
  // M3: the customer left the user's scope — Retry only once it is back on the phone; otherwise remove it (confirmed).
  const leftScope = op.status === 'FAILED' && customerLeftScope(op);
  const customerBack = leftScope && recordName !== null;
  const masters = useMasters(CODE_LISTS);
  /** A payload value as words: status / kind / master labels; a code without one is left out (null), typed text stays. */
  const codeLabel = (field: string, v: string): string | null => {
    if (field === 'status') return statusLabel(v);
    if (field === 'kind') return i18n.exists(`correction.kind.${v}`) ? t(`correction.kind.${v}`) : null;
    const list = op.entity === 'attendance_correction' && field === 'reasonCode' ? MASTER_LIST.attendanceCorrectionReason : CODE_FIELDS[field];
    if (!list) return isCode(v) ? null : v;
    const l = masters.labelOf(list, v);
    return l && l !== v ? l : null;
  };
  // Simulator low: "The change:" is followed by what the change was — its fields, else the card's title.
  // Simulator round 5 M1: a check-out is said with its time ("Check-out: 18:57"), never "Check-out: Yes".
  const shownPayload = (o: OutboxOperation) => (o.entity === 'attendance' && o.payload.checkOut === true ? { ...o.payload, checkOut: checkOutTimeOf(o) ?? o.payload.checkOut } : o.payload);
  const changeText = () => `${t('sync.theChange')}\n${payloadSummary(Object.assign({}, shownPayload(op), ...sameCustomer.map(shownPayload)), t, i18n.language, (k) => i18n.exists(k), codeLabel) || title}`;
  const confirmDiscard = () =>
    Alert.alert(t('sync.discardConfirmTitle'), [t('sync.discardConfirmBody'), changeText()].join('\n\n'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('sync.discardConfirm'),
        style: 'destructive',
        onPress: () =>
          void (async () => {
            for (const o of [op, ...sameCustomer]) await actions.discardLeftScopeOp(o.operationId);
          })(),
      },
    ]);
  // §11.12: refusals a retry never fixes — the day needs an attendance correction, or the server already has it.
  const correction = correctionNeeded(op);
  // A check-out / break for a day the server had already closed (automatic check-out): nothing more is needed.
  const closedDay = closedDayOp(op);
  // PHASE9 §3.3: the server's break refusals carry no reason code — said in words here.
  const breakReason = breakRefusalReason(op);
  const onServer = alreadyOnServer(op);
  // M1: any refused op may be removed (confirmed; the server's copy is loaded again) — except the flows of their own.
  const online = useApp((s) => s.online);
  // Simulator round 5 H3: a refused completion is fixed on the visit (everything entered is kept): never only Remove.
  const completion = completionRefusal(op, op.entity === 'visit' && !!wf && stateOf(wf, String((op.payload as { status?: unknown }).status ?? ''))?.category === 'DONE');
  // Simulator round 5 M1: a check-out behind a check-in refused because a correction marked the day: the only copy of
  // its time — never removed from here, taken into the same correction request.
  // Review of f098e13 (blocker): also behind a check-in whose day the server has without this check-out.
  const behindCorrection =
    op.status === 'FAILED' && op.lastErrorCode === DEPENDENCY_REFUSED && op.entity === 'attendance' && !!head && (checkInMarkedByCorrection(head) || keepsCheckOutIds.includes(head.operationId)) ? head : null;
  // Simulator round 6 R2: waits for its day's correction (waiting or still allowed) — goes by itself, never removed here.
  const waitsCorrection = !behindCorrection && !checkInMarkedByCorrection(op) && !correctionNeeded(op) ? waitsForCorrection : null;
  // Simulator round 6 L6: the day's check-in, once its correction was applied, may be removed (with its check-out).
  const settledCheckIn = op.entity === 'attendance' && op.op === 'CREATE' && op.status === 'FAILED' && settledIds.includes(op.operationId);
  // Review of f098e13 (blocker): the only copy of a check-out time waits on this check-in — never removed from here.
  const keepsCheckOut = keepsCheckOutIds.includes(op.operationId);
  // …and that day's own changes held on it (check-out, breaks) say so; they go with it (no Remove of their own).
  const applied = !behindCorrection && op.status === 'FAILED' && op.entity === 'attendance' ? appliedDate : null;
  // Phase 11: an attendance change is never offered for removal before the day states are read (a check-out whose
  // check-in keeps it would briefly show the ordinary Remove)
  const removable = !keepsCheckOut && !(op.entity === 'attendance' && !statesLoaded) && (settledCheckIn || (canDiscard(op) && !leftScopeIssue(op) && !evidenceResolvable(evidenceMissing(op)) && !closedDayOp(op) && !completion && !behindCorrection && !waitsCorrection && !applied));
  // Coordinator 2026-12-29: refused work exists only on this phone — what Remove deletes for good is said plainly first
  // (read with the card, so the question opens at once).
  const lossRead = useLocalQuery(async () => (removable ? actions.unsendableLoss(op.operationId).catch(() => null) : null), [op.operationId, removable, op.updatedAt]);
  const confirmDiscardUnsendable = () => {
    // Review of 86b1d3c (2): what goes could not be read → said so, never nothing
    const loss = lossRead.data ?? null;
    const lossText = !loss
      ? t('sync.discardLossUnknown')
      : loss.files && loss.notes
      ? t('sync.discardLossBoth', { count: loss.files })
      : loss.files
        ? t('sync.discardLossFiles', { count: loss.files })
        : loss.notes
          ? t('sync.discardLossNotes')
          : null;
    Alert.alert(t('sync.discardConfirmTitle'), [t('sync.discardUnsendableBody'), lossText, dependents ? t('sync.discardWithDependents', { count: dependents }) : null, changeText()].filter(Boolean).join('\n\n'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('sync.discardConfirm'), style: 'destructive', onPress: () => void actions.discardUnsendableOp(op.operationId).catch(() => Alert.alert(t('sync.discardConfirmTitle'), t('sync.discardNeedsConnection'))) },
    ]);
  };
  // PHASE7 §11.7.4: refused until evidence is added (details.missing: gps / comment): said readably, added here.
  const missing = evidenceMissing(op);
  const p = op.payload as Record<string, unknown>;
  const server = (op.serverRecord ?? null) as Record<string, unknown> | null;
  // Simulator M1: custom records are named by their entity and fields (labels from the published schema).
  const recordInfo = useLocalQuery(async () => {
    if (op.entity !== 'entity_record') return null;
    const row = await repos.fieldRecords.get('entity_record', op.entityId).catch(() => null);
    const key = typeof p.entityKey === 'string' ? p.entityKey : typeof row?.record.entityKey === 'string' ? row.record.entityKey : null;
    const ent = key ? (await actions.storedEntities()).find((e) => e.key === key) ?? null : null;
    return { ent, schema: parseSchema(ent?.definition.schema) };
  }, [op.operationId]);
  // Simulator round 5 L1: a record refused for its fields names them here and opens the record (its screen marks them).
  const refusedFields =
    op.status === 'FAILED' && op.lastErrorCode === 'VALIDATION_FAILED'
      ? refusedFieldLabels(new ApiError('VALIDATION_FAILED', '', false, op.lastErrorDetails ?? undefined), (k) =>
          op.entity === 'entity_record' ? fieldLabelOf(recordInfo.data?.schema, k, i18n.language) : i18n.exists(`sync.field.${k}`) ? t(`sync.field.${k}`) : null,
        )
      : [];
  const link = recordLink(op, recordInfo.data?.ent?.key ?? (typeof p.entityKey === 'string' ? p.entityKey : null));
  const entityName = recordInfo.data?.ent ? label(recordInfo.data.ent.labels, i18n.language, recordInfo.data.ent.key) : t(`sync.entity.${op.entity}`, { defaultValue: t('sync.entity.record') });
  const recordLines =
    op.status !== 'CONFLICT'
      ? null
      : op.entity === 'entity_record'
        ? recordConflictLines(p, server, recordInfo.data?.schema ?? null, i18n.language)
        : op.entity === 'customer'
          ? customerConflictLines(p, server, (k) => t(k))
          : null;
  // Status codes are tenant workflow data: show the workflow state label, never the raw code.
  const statusLabel = (code: unknown): string => {
    if (code === undefined || code === null || code === '') return '';
    const c = String(code);
    const st = op.entity === 'visit' && wf ? stateOf(wf, c) : undefined;
    return st ? label(st.labels, i18n.language, c) : t(`status.${c}`, { defaultValue: c });
  };
  // Action codes (check_in, complete…): translated label, else the label of the state the transition leads to.
  const actionLabel = (action: string): string => {
    if (i18n.exists(`sync.action.${action}`)) return t(`sync.action.${action}`);
    const flow = op.entity === 'visit' ? wf : op.entity === 'task' ? taskWf : op.entity === 'expense_claim' ? claimWf : undefined;
    const named = flow ? transitionLabel(flow, action, i18n.language) : null;
    if (named) return named;
    const to = op.entity === 'visit' && wf ? wf.transitions.find((tr) => tr.action === action)?.to : undefined;
    return to ? statusLabel(to) : t('sync.op.ACTION');
  };
  const opLabel = op.action ? actionLabel(op.action) : t(`sync.op.${op.op}`);
  const title = opTitle(op, {
    recordName,
    statusLabel,
    opLabel,
    entityLabel: entityName,
    date: formatDay(new Date(op.createdAt), i18n.language),
    t: (k, o) => t(k, o),
  });
  const valueOf = (r: Record<string, unknown>) => conflictValue(op.entity, p, r, statusLabel, { when: (iso) => formatDateTime(iso, i18n.language), mineAt: op.clientTime, t: (k, o) => t(k, o) });
  // KEEP_SERVER throws my change away: never on a single tap.
  const confirmKeepServer = () =>
    Alert.alert(t('sync.keepServerConfirmTitle'), t('sync.keepServerConfirmBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('sync.keepServerConfirm'), style: 'destructive', onPress: () => void actions.resolveConflict(op.operationId, 'KEEP_SERVER') },
    ]);
  return (
    <Card testID={`op-${op.status}`}>
      <Row>
        <Pill label={entityName} tone="primary" />
        <Pill label={opLabel} />
        <Row style={{ flex: 1, justifyContent: 'flex-end' }}>
          <SyncBadge status={op.status} held={held} />
        </Row>
      </Row>
      <Body style={{ fontWeight: '700' }}>{title}</Body>
      <Body muted>{formatDateTime(op.createdAt, i18n.language)} · {t('sync.attempts', { count: op.attempts })}</Body>
      {waiting ? <Body testID="op-waiting-earlier" muted>{t('sync.waitingEarlier')}</Body> : null}
      {waitsForCheckIn ? (
        <Body testID="op-waits-for-check-in" muted>
          {waitsForCheckIn.date ? t('sync.waitsForCheckIn', { date: formatDate(waitsForCheckIn.date, i18n.language) }) : t('sync.waitsForCheckInNoDate')}
        </Body>
      ) : null}
      {handedOver(op) ? (
        <HandedOverNotice op={op} />
      ) : waitingForSubscription ? (
        <Body testID="op-waiting-subscription" muted>{t('sync.waitingSubscription')}</Body>
      ) : waitingForModule ? (
        <Body testID="op-waiting-module" muted>{t('sync.waitingModule', { module: moduleName(moduleKey) })}</Body>
      ) : duplicate ? (
        <>
          <Body testID="op-duplicate">{t('sync.duplicateHelp', { count: candidates.length })}</Body>
          {candidates.filter((c) => !c.outOfScope).slice(0, 3).map((c) => (
            <Body key={c.id} muted>{`• ${c.name || c.code || t('common.notAvailable')}${c.code && c.name ? ` (${c.code})` : ''}`}</Body>
          ))}
          {candidates.some((c) => c.outOfScope) ? <Body testID="op-duplicate-hidden" muted>{`• ${t('customers.dup.hidden')}`}</Body> : null}
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: DUPLICATE_SUSPECTED })}</Body>
          <Button testID="resolve-duplicate" icon="checklist" title={t('sync.resolveDuplicate')} loading={dupBusy} onPress={() => setDupOpen(true)} />
          <DuplicateSheet visible={dupOpen} candidates={candidates} source="server" laterEdits={laterEdits} onChoose={(c) => void chooseDuplicate(c)} onClose={() => setDupOpen(false)} />
        </>
      ) : completion ? (
        <CompletionFix op={op} refusal={completion} />
      ) : missing ? (
        <EvidenceFix op={op} missing={missing} />
      ) : customerLeftScope(op) ? (
        <>
          <Body testID="op-customer-left-scope">{t(customerBack ? 'sync.customerBackInScope' : 'sync.customerLeftScope')}</Body>
          {sameCustomer.length ? <Body testID="op-customer-left-scope-more" muted>{t('sync.sameCustomerEdits', { count: sameCustomer.length + 1 })}</Body> : null}
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
          {leftScope ? (
            <Row>
              {customerBack ? (
                <Button
                  testID="retry-left-scope"
                  title={t('common.retry')}
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={() =>
                    void (async () => {
                      for (const o of [op, ...sameCustomer]) await actions.retryLeftScopeOp(o.operationId);
                    })()
                  }
                />
              ) : null}
              <Button testID="discard-op" icon="close" title={t('sync.discard')} variant="secondary" style={{ flex: 1 }} onPress={confirmDiscard} />
            </Row>
          ) : null}
        </>
      ) : closedDay ? (
        <ClosedDayNotice op={op} />
      ) : breakReason ? (
        <>
          <Body testID="op-break-refused">{t(`errors.field.${breakReason}`)}</Body>
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
        </>
      ) : correction ? (
        <>
          <Body testID="op-correction-needed">{errorText(op.lastErrorCode ?? '', op.lastErrorDetails)}</Body>
          {settledCheckIn && correction.date ? (
            <Body testID="op-correction-applied" muted>{t(appliedKey('checkIn', correction.date, correctedDates), { date: formatDate(correction.date, i18n.language) })}</Body>
          ) : (
            <Body testID="op-correction-help" muted>
              {correction.date ? t('sync.correctionHelp_date', { date: formatDate(correction.date, i18n.language) }) : t('sync.correctionHelp')}
            </Body>
          )}
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: correction.reason })}</Body>
        </>
      ) : checkInMarkedByCorrection(op) ? (
        <MarkedByCorrection op={op} checkOut={dayCheckOut} settled={settledIds} corrected={correctedDates} />
      ) : checkInDuplicate(op) ? (
        // Simulator round 4 H1: a check-in refused DUPLICATE is the only copy of it — sent again, never "on the server"
        // unless the server really has a check-in for that date.
        <>
          {settledCheckIn ? <Body testID="op-correction-applied">{t(appliedKey('checkIn', String(op.payload.date ?? ''), correctedDates), { date: formatDate(String(op.payload.date ?? ''), i18n.language) })}</Body> : null}
          {keepsCheckOut ? (
            // Phase 11 B4: the server already has an earlier check-out of that day — the choice is on the check-out card
            <Body testID="op-check-in-keeps-check-out" muted>
              {t(earlierCheckOuts[op.operationId] ? 'sync.checkInServerHasEarlierCheckOut' : 'sync.checkInKeepsCheckOut', { date: formatDate(String(op.payload.date ?? ''), i18n.language) })}
            </Body>
          ) : null}
          <Body testID={checkInOnServer(op) ? 'op-check-in-on-server' : checkInRefusedAgain(op) ? 'op-check-in-refused-again' : 'op-check-in-retry'} muted={settledCheckIn}>
            {checkInOnServer(op)
              ? t('sync.checkInOnServer', { date: formatDate(String((op.lastErrorDetails as { date?: unknown } | null)?.date ?? op.payload.date ?? ''), i18n.language) })
              : checkInRefusedAgain(op)
                ? t('sync.checkInRefusedAgain', { date: formatDate(String(op.payload.date ?? ''), i18n.language) })
                : t('sync.checkInRetry')}
          </Body>
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
        </>
      ) : onServer ? (
        <>
          <Body testID="op-already-on-server">{t('sync.alreadyOnServer')}</Body>
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
        </>
      ) : behindCorrection ? (
        <MarkedByCorrection op={behindCorrection} change={op} checkOut={dayCheckOut} settled={settledIds} corrected={correctedDates} earlier={earlierCheckOuts[behindCorrection.operationId] ?? null} />
      ) : applied ? (
        <>
          <Body testID="op-correction-applied">{t(appliedKey(op.payload.checkOut === true ? 'checkOut' : 'change', applied, correctedDates), { date: formatDate(applied, i18n.language) })}</Body>
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
        </>
      ) : waitsCorrection ? (
        <>
          <WaitsForCorrectionText op={op} wait={waitsCorrection} />
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
        </>
      ) : op.status === 'FAILED' && op.lastErrorCode === DEPENDENCY_REFUSED ? (
        <>
          <Body testID="op-dependency-refused">{t('sync.dependencyRefused')}</Body>
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: DEPENDENCY_REFUSED })}</Body>
        </>
      ) : op.status === 'FAILED' && op.lastErrorCode === DEPENDENCY_MISSING ? (
        <>
          <Body testID="op-dependency-missing">{t('sync.dependencyMissing')}</Body>
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: DEPENDENCY_MISSING })}</Body>
        </>
      ) : forbidden && op.status !== 'CONFLICT' ? (
        <>
          <Body testID="op-forbidden">{t(forbidden.key)}</Body>
          {op.entity === 'visit' && attendanceRefused(op) ? <Body testID="op-waits-day-check-in" muted>{t('sync.waitsForDayCheckIn')}</Body> : null}
          <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: forbidden.code })}</Body>
          {forbidden.disclosure ? (
            <Button testID="op-review-disclosure" icon="location" title={t('disclosure.review')} variant="secondary" onPress={() => router.push({ pathname: '/(app)/location-disclosure', params: { from: 'action' } })} />
          ) : null}
        </>
      ) : op.lastErrorCode && op.status !== 'CONFLICT' ? (
        <>
          <Body muted>{errorText(op.lastErrorCode, op.lastErrorDetails)}</Body>
          {refusedFields.length ? <Body testID="op-refused-fields">{t('field.refusedFields', { count: refusedFields.length, fields: refusedFields.join(', ') })}</Body> : null}
          {refusedFields.length && link ? <Button testID="op-open-record" variant="secondary" icon="edit" title={t('sync.openRecord', { record: entityName })} onPress={() => router.push(link as never)} /> : null}
          {op.status === 'FAILED' || op.status === 'BLOCKED_BY_POLICY' ? (
            <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: op.lastErrorCode })}</Body>
          ) : null}
        </>
      ) : null}
      {isRealCheckOut(op) && op.status === 'FAILED' && retryUseless(op) && !earlyCheckOut(op) && !closedDay && !behindCorrection && !applied && !waitsCorrection && op.lastErrorCode !== DEPENDENCY_REFUSED ? (
        <RefusedCheckOutCorrection op={op} />
      ) : null}
      {(op.status === 'FAILED' && !duplicate && !leftScope && !retryUseless(op) && !evidenceResolvable(missing) && !completion && !behindCorrection && !waitsCorrection && !applied) || (op.status === 'BLOCKED_BY_POLICY' && !stillOff) ? (
        <Button testID="retry-op" title={t('common.retry')} variant="secondary" onPress={() => actions.retryOp(op.operationId)} />
      ) : null}
      {removable ? (
        <>
          {!online ? <Body testID="discard-op-offline" muted>{t('sync.discardNeedsConnection')}</Body> : null}
          <Button testID="discard-op" icon="close" title={t('sync.discard')} variant="secondary" disabled={!online} onPress={confirmDiscardUnsendable} />
        </>
      ) : null}
      {op.status === 'CONFLICT' && !closedDay ? (
        <>
          <Body>{t('sync.conflictHelp')}</Body>
          {recordLines ? (
            recordLines.map((l) => (
              <View key={l.key} testID={`conflict-field-${l.key}`} style={{ gap: 2 }}>
                <Body style={{ fontWeight: '700' }}>{l.label}</Body>
                {server ? <Body muted>{t('sync.serverValue', { value: l.server })}</Body> : null}
                <Body muted>{t('sync.myValue', { value: l.mine })}</Body>
              </View>
            ))
          ) : (
            <>
              {server ? <Body muted>{t('sync.serverValue', { value: valueOf(server) })}</Body> : null}
              <Body muted>{t('sync.myValue', { value: valueOf(p) })}</Body>
            </>
          )}
          <Row>
            <Button testID="keep-server" title={t('sync.keepServer')} variant="secondary" style={{ flex: 1 }} onPress={confirmKeepServer} />
            <Button testID="keep-mine" title={t('sync.keepMine')} style={{ flex: 1 }} onPress={() => actions.resolveConflict(op.operationId, 'KEEP_MINE')} />
          </Row>
        </>
      ) : null}
    </Card>
  );
}

/**
 * P11-C49: work on a visit handed to someone else meanwhile — the server kept it for the office. Said in one sentence;
 * "Seen" marks it read; it then goes from the phone once its files are sent (never Remove, never Retry).
 */
function HandedOverNotice({ op }: { op: OutboxOperation }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const d = (op.lastErrorDetails ?? {}) as { toUserName?: unknown; handedOverAt?: unknown };
  const name = typeof d.toUserName === 'string' && d.toUserName.trim() ? d.toUserName.trim() : null;
  const at = typeof d.handedOverAt === 'string' && Number.isFinite(Date.parse(d.handedOverAt)) ? formatDay(new Date(d.handedOverAt), i18n.language) : null;
  const sentence = name && at ? t('sync.handedOver', { name, date: at }) : name ? t('sync.handedOverNoDate', { name }) : at ? t('sync.handedOverNoName', { date: at }) : t('sync.handedOverPlain');
  const seen = handedOverSeen(op);
  return (
    <>
      <Body testID="op-handed-over">{sentence}</Body>
      {seen ? (
        <Body testID="op-handed-over-seen" muted>{t('sync.handedOverSeen')}</Body>
      ) : (
        <Button
          testID="op-handed-over-ok"
          icon="check"
          variant="secondary"
          title={t('sync.handedOverOk')}
          loading={busy}
          onPress={() => {
            setBusy(true);
            void actions.markHandedOverSeen(op.operationId).finally(() => setBusy(false));
          }}
        />
      )}
    </>
  );
}

/**
 * P11-C49: work refused after a hand-over that I sent or that concerns my visit (the server's list, first page, kept
 * for offline). A simple list; nothing to do here — the office decides. Shown only when there is something.
 */
function HandoverConflictsCard() {
  const { t, i18n } = useTranslation();
  const me = useApp((s) => s.bootstrap?.user.id ?? null);
  const visits = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'visits'));
  // Review of 6a1e12d (7): read again after each sync, not on every local change (dataVersion moves several times per sync)
  const lastSyncAt = useApp((s) => s.lastSyncAt);
  const read = useCachedRead(() => (visits ? actions.handoverConflicts() : Promise.resolve({ cached: null })), [visits, lastSyncAt]);
  const rows: HandoverConflict[] = read.data ?? [];
  // P11-M71: drafts typed for visits that left this phone (local, offline too)
  const left = useLocalQuery(() => (visits ? actions.leftVisitDrafts() : Promise.resolve([] as LeftDraft[])), [visits]);
  const drafts = left.data ?? [];
  if (!visits || (!rows.length && !drafts.length)) return null;
  return (
    <Card testID="sync-handover-conflicts">
      <Body style={{ fontWeight: '700' }}>{t('sync.handoverList.title')}</Body>
      {drafts.length ? <LeftDraftLines drafts={drafts} /> : null}
      {rows.length ? <Body muted>{t('sync.handoverList.help')}</Body> : null}
      {rows.length ? <AsOfNotice testID="sync-handover-conflicts-as-of" fetchedAt={read.fetchedAt} error={read.error} /> : null}
      {rows.map((r) => {
        const mine = r.submittedBy.id === me;
        const customer = r.customerName ?? t('common.notAvailable');
        // review of 6a1e12d (9): without a name a sentence of its own (a filler name does not fit every language)
        const who = mine ? r.heldBy.name : r.submittedBy.name;
        return (
          <View key={r.id} testID={`sync-handover-conflict-${r.id}`} style={{ gap: 2 }}>
            <Body style={{ fontWeight: '600' }}>{`${customer} · ${formatDate(r.plannedDate, i18n.language)}`}</Body>
            <Body muted>{who ? t(mine ? 'sync.handoverList.mine' : 'sync.handoverList.theirs', { name: who }) : t(mine ? 'sync.handoverList.mineNoName' : 'sync.handoverList.theirsNoName')}</Body>
            {r.cause ? <Body muted testID={`sync-handover-conflict-${r.id}-cause`}>{t(`sync.handoverList.cause.${r.cause}`)}</Body> : null}
          </View>
        );
      })}
    </Card>
  );
}

/**
 * P11-M71: a draft typed for a visit that went to somebody else (or is no longer on the phone): which visit, who has
 * it now when known, that it was started and not sent. Open = read only; Discard = asked first (cannot be brought
 * back). Never sent, never deleted by itself; when the visit comes back the draft opens on it again.
 */
function LeftDraftLines({ drafts }: { drafts: LeftDraft[] }) {
  const { t, i18n } = useTranslation();
  const discard = (d: LeftDraft) =>
    Alert.alert(t('sync.leftDraft.discardTitle'), t('sync.leftDraft.discardBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('sync.leftDraft.discard'), style: 'destructive', onPress: () => void actions.discardLeftVisitDraft(d.draftKey).catch(() => undefined) },
    ]);
  return (
    <View testID="sync-left-drafts" style={{ gap: spacing.sm }}>
      {drafts.map((d) => {
        const id = d.draftKey.replace(/[^A-Za-z0-9_-]/g, '_');
        const what = [d.customerName ?? t('common.notAvailable'), d.plannedDate ? formatDate(d.plannedDate, i18n.language) : null].filter(Boolean).join(' · ');
        return (
          <View key={d.draftKey} testID={`sync-left-draft-${id}`} style={{ gap: 2 }}>
            <Body style={{ fontWeight: '600' }}>{what}</Body>
            <Body muted testID={`sync-left-draft-${id}-owner`}>{t(leftDraftOwnerKey(d), { name: d.toUserName })}</Body>
            <Body testID={`sync-left-draft-${id}-text`}>{t(leftDraftKindKey(d.kind))}</Body>
            <Row style={{ gap: spacing.sm }}>
              <Button testID={`sync-left-draft-${id}-open`} variant="secondary" icon="eye" title={t('sync.leftDraft.open')} style={{ flex: 1 }} onPress={() => router.push({ pathname: '/(app)/left-draft', params: { key: d.draftKey } })} />
              <Button testID={`sync-left-draft-${id}-discard`} variant="secondary" icon="close" title={t('sync.leftDraft.discard')} style={{ flex: 1 }} onPress={() => discard(d)} />
            </Row>
          </View>
        );
      })}
    </View>
  );
}

/**
 * PHASE7 §11.7.4 — an op refused with EVIDENCE_REQUIRED: what is missing in words ("GPS location needed", "Comment
 * needed"), and the means to add it here (type the comment, capture the position); it is then sent again.
 */
function EvidenceFix({ op, missing }: { op: OutboxOperation; missing: string[] }) {
  const { t } = useTranslation();
  const fieldAction = useFieldAction();
  const errorText = useErrorText();
  const [comment, setComment] = useState('');
  const [commentErr, setCommentErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const needsComment = missing.includes('comment');
  const needsGps = missing.includes('gps');
  const resolvable = evidenceResolvable(missing);
  const send = async () => {
    if (needsComment && !comment.trim()) return setCommentErr(t('sync.evidence.commentRequired'));
    setCommentErr(null);
    setErr(null);
    setBusy(true);
    try {
      const location = needsGps ? await getLocation(true) : null;
      if (needsGps && !location) return setErr(t('sync.evidence.gpsFailed'));
      await actions.supplyVisitEvidence(op.operationId, { comment: needsComment ? comment : null, location });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Body testID="op-evidence">{t('sync.evidence.help')}</Body>
      {missing.map((k) => (
        <Body key={k} testID={`op-evidence-kind-${k}`} muted>{`• ${t(`sync.evidence.kind.${k}`, { max: k === 'documents_too_many' ? VISIT_ACTION_MAX_DOCUMENTS : VISIT_ACTION_MAX_PHOTOS, defaultValue: t('sync.evidence.kind.other', { code: k }) })}`}</Body>
      ))}
      {missing.length === 0 ? <Body muted>{t('errors.EVIDENCE_REQUIRED')}</Body> : null}
      <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: missing.length ? `${EVIDENCE_REQUIRED} · ${missing.join(', ')}` : EVIDENCE_REQUIRED })}</Body>
      {resolvable && needsComment ? (
        <TextField testID="op-evidence-comment" label={t('sync.evidence.commentLabel')} value={comment} onChangeText={setComment} multiline maxLength={2000} error={commentErr} />
      ) : null}
      {err ? <Body testID="op-evidence-error" muted>{err}</Body> : null}
      {resolvable ? (
        <Button
          testID="op-evidence-send"
          icon={needsGps ? 'location' : 'sync'}
          title={needsGps ? t('sync.evidence.sendWithLocation') : t('sync.evidence.send')}
          loading={busy}
          onPress={() => (needsGps ? fieldAction(() => void send()) : void send())}
        />
      ) : null}
    </>
  );
}

/**
 * Simulator round 5 H3 — a completion the server refused for something added on the visit (photos, signature, the
 * purpose's form, an outcome, the minimum time): what is missing in words, and the visit opened to add it; everything
 * entered before (outcome, notes, photos, form answers, follow-up) comes back with it and is sent again from there.
 */
function CompletionFix({ op, refusal }: { op: OutboxOperation; refusal: NonNullable<ReturnType<typeof completionRefusal>> }) {
  const { t } = useTranslation();
  const kinds = refusal.missing;
  const code = kinds.length ? `${op.lastErrorCode ?? ''} · ${kinds.join(', ')}` : (op.lastErrorCode ?? '');
  return (
    <>
      <Body testID="op-completion-fix">{t('sync.completionFix.help')}</Body>
      {kinds.map((k) => (
        <Body key={k} testID={`op-evidence-kind-${k}`} muted>
          {`• ${k === 'minimum_time' && refusal.minutes ? t('errors.field.MIN_DURATION_n', { minutes: refusal.minutes.lasted, required: refusal.minutes.required }) : t(`sync.evidence.kind.${k}`, { max: k === 'documents_too_many' ? VISIT_ACTION_MAX_DOCUMENTS : VISIT_ACTION_MAX_PHOTOS, defaultValue: t('sync.evidence.kind.other', { code: k }) })}`}
        </Body>
      ))}
      {kinds.length === 0 ? <Body muted>{t('errors.EVIDENCE_REQUIRED')}</Body> : null}
      {/* Review 3bcfab4 (accepted): after a minimum-time refusal the visit ends when it is sent again. */}
      {kinds.includes('minimum_time') ? <Body testID="op-completion-ends-now">{t('visit.fix.endsNow')}</Body> : null}
      <Body testID="op-completion-fix-kept" muted>{t('sync.completionFix.kept')}</Body>
      <Body testID="op-error-code" muted style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code })}</Body>
      <Button testID="op-completion-open" icon="visit" title={t('sync.completionFix.open')} onPress={() => router.push({ pathname: '/(app)/visit/[id]', params: { id: op.entityId } })} />
    </>
  );
}

/** Count tile on the dark header (queue / conflicts / issues at a glance). */
function StatOnHero({ value, label: text, alert, testID }: { value: number; label: string; alert?: boolean; testID?: string }) {
  const theme = useTheme();
  // Four tiles share one row: tight padding and up to two label lines so Hindi / Marathi labels fit (M-L5).
  return (
    <View testID={testID} accessible accessibilityLabel={`${text}: ${value}`} style={{ flex: 1, minWidth: 0, backgroundColor: theme.heroButton, borderRadius: radius.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, gap: 2 }}>
      <Text maxFontSizeMultiplier={1.3} style={{ color: theme.onHero, fontSize: font.xl, fontWeight: '800' }}>{value}</Text>
      <Row style={{ gap: 4, alignItems: 'flex-start' }}>
        {alert ? <View style={{ width: 7, height: 7, borderRadius: 4, marginTop: 5, backgroundColor: theme.accent }} /> : null}
        <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={{ flexShrink: 1, color: theme.onHeroMuted, fontSize: font.xs, lineHeight: 16, fontWeight: '600' }}>{text}</Text>
      </Row>
    </View>
  );
}

/**
 * PHASE9 §1: evidence files kept on this phone — waiting to upload after their record, refused, or no longer readable
 * on the phone ("evidence missing"). Files are never deleted before the server has them; "Retry" sends again.
 */
/** Result of "Retry" on failed files (UI review M17): every file is tried; failures are counted, never thrown. */
type RetryResult = { total: number; retried: number; failed: number; reason: string | null };

/** Rows shown in the sync centre; the rest is counted (a phone may hold hundreds after days offline). */
const MAX_FILE_ROWS = 30;
/** Bytes as KB / MB in the phone's language. */
function formatFileSize(bytes: number, lng: string): string {
  const mb = bytes / 1_048_576;
  const fmt = (n: number, unit: string) => `${latinDigits(new Intl.NumberFormat(LOCALE_TAG[isSupported(lng) ? lng : 'en'], { maximumFractionDigits: 1 }).format(n))} ${unit}`;
  return mb >= 1 ? fmt(mb, 'MB') : fmt(Math.max(bytes / 1024, 0.1), 'KB');
}

function FilesCard() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const counts = useApp((s) => s.fileCounts);
  const online = useApp((s) => s.online);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RetryResult | null>(null);
  // Evidence no longer on the phone: which records it belongs to, so the person knows where to take it again.
  // PHASE10 §2: every file not yet on the server is listed (kind, size, state) with its own Retry.
  const files = useLocalQuery(
    async () => (counts.pending || counts.failed || counts.missing ? (await actions.evidenceFiles()).filter((f) => f.status !== 'UPLOADED').sort((a, b) => a.createdAt - b.createdAt) : []),
    [counts.pending, counts.failed, counts.missing],
  );
  const missing = { data: (files.data ?? []).filter((f) => f.status === 'LOCAL_MISSING') };
  // P11-C49: waiting files held by a change the server refused for good — said why, with the way to that change.
  const refusedOps = useApp((s) => s.counts.failed);
  const conflictOps = useApp((s) => s.counts.conflicts);
  const behind = useLocalQuery(() => (counts.pending ? actions.filesBehindRefusal() : Promise.resolve(new Map<string, FileHeldBy>())), [counts.pending, refusedOps, conflictOps]);
  const heldList = [...(behind.data?.values() ?? [])];
  const behindCount = heldList.filter((b) => b.kind === 'REFUSED').length;
  const waitingCount = heldList.length - behindCount;
  // one button per visit (all files, not only the rows shown), each named by its customer for a screen reader
  const behindVisits = [...new Map(heldList.filter((b) => b.entity === 'visit').map((b) => [b.entityId, b])).values()];
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  async function retryOne(id: string) {
    setRowBusy(id);
    setRowError(null);
    try {
      await actions.retryFile(id);
      files.reload();
    } catch (e) {
      setRowError({ id, text: errorText(e) });
    } finally {
      setRowBusy(null);
    }
  }
  if (!counts.pending && !counts.failed && !counts.missing && !result) return null;
  async function retryAll() {
    setBusy(true);
    const r: RetryResult = { total: 0, retried: 0, failed: 0, reason: null };
    try {
      const files = (await actions.evidenceFiles()).filter((f) => f.status === 'FAILED');
      r.total = files.length;
      for (const f of files) {
        try {
          await actions.retryFile(f.id);
          r.retried++;
        } catch (e) {
          r.failed++;
          r.reason ??= errorText(e);
        }
      }
    } catch (e) {
      r.reason = errorText(e);
      r.failed = Math.max(r.failed, 1);
    } finally {
      setResult(r);
      setBusy(false);
    }
  }
  const visitIds = [...new Set((missing.data ?? []).filter((f) => f.parentType === 'visit' && f.parentId).map((f) => f.parentId!))];
  return (
    <Card testID="sync-files">
      <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
        <IconChip name="cloudUpload" size={36} tone={counts.missing || counts.failed ? 'danger' : 'primary'} />
        <View style={{ flex: 1, gap: spacing.xs }}>
          {counts.pending ? <Body testID="sync-files-pending">{t('files.pending', { count: counts.pending })}</Body> : null}
          {counts.failed ? <Body testID="sync-files-failed">{t('files.failed', { count: counts.failed })}</Body> : null}
          {counts.missing ? <Body testID="sync-files-missing">{t('files.missing', { count: counts.missing })}</Body> : null}
          {counts.missing ? <Body muted testID="sync-files-missing-help">{t('files.missingHelp')}</Body> : null}
          {behindCount ? <Body testID="sync-files-behind-refused">{t('files.behindRefused', { count: behindCount })}</Body> : null}
          {waitingCount ? <Body testID="sync-files-behind-waiting">{t('files.behindWaiting', { count: waitingCount })}</Body> : null}
          {counts.held ? <Body muted testID="sync-files-held">{t('files.heldModule', { count: counts.held })}</Body> : null}
          {result ? (
            <Body testID="sync-files-retry-result">
              {[t('files.retryResult', { retried: result.retried, total: result.total }), result.failed ? t('files.retryFailed', { count: result.failed, reason: result.reason ?? '' }) : null].filter(Boolean).join(' ')}
            </Body>
          ) : null}
        </View>
      </Row>
      {(files.data ?? []).slice(0, MAX_FILE_ROWS).map((f) => (
        <View key={f.id} testID={`sync-file-${f.id}`} style={{ gap: spacing.xs, paddingVertical: spacing.xs }}>
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.sm }}>
            <Body style={{ fontWeight: '700', flexShrink: 1 }}>{t(`files.purpose.${f.purpose}`, { defaultValue: t('files.purpose.OTHER') })}</Body>
            <Pill testID={`sync-file-${f.id}-state`} label={t(`files.state.${f.status}`)} tone={f.status === 'FAILED' || f.status === 'LOCAL_MISSING' ? 'danger' : f.status === 'UPLOADING' ? 'info' : 'neutral'} />
          </Row>
          <Body muted>{[formatFileSize(f.sizeBytes, i18n.language), f.capturedAt ? formatDateTime(f.capturedAt, i18n.language) : null].filter(Boolean).join(' · ')}</Body>
          {f.status !== 'FAILED' && (f.unconfirmedTries ?? 0) >= FILE_UNCONFIRMED_NOTE_AFTER ? (
            <Body muted testID={`sync-file-${f.id}-unconfirmed`}>{t('files.unconfirmed', { count: f.unconfirmedTries ?? 0 })}</Body>
          ) : null}
          {behind.data?.get(f.id)?.kind === 'REFUSED' ? <Body muted testID={`sync-file-${f.id}-refused`}>{t('files.waitsRefused')}</Body> : null}
          {behind.data?.has(f.id) && behind.data.get(f.id)!.kind !== 'REFUSED' ? <Body muted testID={`sync-file-${f.id}-waits-change`}>{t('files.waitsChange')}</Body> : null}
          {f.status === 'FAILED' && f.lastError ? <Body muted testID={`sync-file-${f.id}-error`}>{t('files.lastError', { reason: t(fileReasonKey(f.lastError, (k) => i18n.exists(k))) })}</Body> : null}
          {f.status === 'FAILED' && f.lastError ? <Body muted testID={`sync-file-${f.id}-code`} style={ERROR_CODE_STYLE}>{t('sync.errorCode', { code: f.lastError })}</Body> : null}
          {f.status === 'FAILED' ? <Button testID={`sync-file-${f.id}-retry`} variant="ghost" icon="refresh" title={t('common.retry')} disabled={!online} loading={rowBusy === f.id} onPress={() => void retryOne(f.id)} /> : null}
          {rowError?.id === f.id ? <Body testID={`sync-file-${f.id}-retry-error`} style={{ color: theme.danger }}>{rowError.text}</Body> : null}
        </View>
      ))}
      {(files.data?.length ?? 0) > MAX_FILE_ROWS ? <Body muted testID="sync-files-more">{t('files.more', { count: (files.data?.length ?? 0) - MAX_FILE_ROWS })}</Body> : null}
      {behindVisits.filter((b) => !visitIds.includes(b.entityId)).map((b) => (
        <Button
          key={`refused-${b.entityId}`}
          testID={`sync-files-refused-visit-${b.entityId}`}
          variant="secondary"
          icon="visit"
          title={b.name ? t('files.openHeldVisitOf', { name: b.name }) : t('files.openRefusedVisit')}
          onPress={() => router.push({ pathname: '/(app)/visit/[id]', params: { id: b.entityId } })}
        />
      ))}
      {visitIds.map((id) => (
        <Button key={id} testID={`sync-files-open-visit-${id}`} variant="secondary" icon="visit" title={t('files.retakeVisit')} onPress={() => router.push({ pathname: '/(app)/visit/[id]', params: { id } })} />
      ))}
      {counts.failed ? <Button testID="sync-files-retry" variant="secondary" icon="refresh" title={t('common.retry')} disabled={!online} loading={busy} onPress={() => void retryAll()} /> : null}
    </Card>
  );
}
