import { useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Alert, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, draftKey, uuid, useApp, useOrgToday } from '../../../core/app';
import { parseOrgSettings } from '../../../core/calendar';
import { canSubmitExpenses, canViewExpenses } from '../../../core/authz';
import { expenseClaimSchema, parseWith } from '../../../core/fieldwork/contract';
import type { NewFileRef } from '../../../core/fieldwork/files';
import { EXPENSE_LIMITS, FieldOpError, type ExpenseItemInput } from '../../../core/fieldwork/ops';
import { claimActionsOf, expenseItemsOf, type ExpenseTypePolicy } from '../../../core/fieldwork/reads';
import { claimActions, claimTotal, distanceAmount, itemHints } from '../../../core/fieldwork/views';
import { MASTER_LIST } from '../../../core/masterLists';
import { initialState, label } from '../../../core/workflow/workflow';
import { formatDate, formatMoney } from '../../../i18n';
import { Body, Button, Card, Choice, Empty, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../ui/components';
import { useMasters } from '../../../ui/customers';
import { ApiError } from '../../../core/api/types';
import { validationIssues } from '../../../core/api/errorText';
import { AsOfNotice, EvidenceStrip, Fact, RecordSyncState, StatusPill, useCachedRead } from '../../../ui/fieldwork';
import { useDraftAutosave } from '../../../ui/forms/draftAutosave';
import { DatePickerSheet, Sheet } from '../../../ui/forms/pickers';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { FirstErrorLine, useFirstError } from '../../../ui/firstError';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../../ui/theme';
import { ClaimCustomFields, claimCustomPatch, useClaimCustomFields } from '../../../ui/claimCustomFields';
import { validate as validateForm } from '../../../core/forms/engine';

/** The sync entity accepts these claim actions from the phone (§11.8); decisions stay on the web / approvals. */
const PHONE_CLAIM_ACTIONS = ['submit', 'withdraw'] as const;

type Item = ExpenseItemInput & { receiptFileIds: string[] };

/**
 * Expense claim (PHASE10 §1.2 #23): view any claim; edit a draft — title, period, items (type from my policy, date,
 * amount or km × rate with the tracked distance, receipts) — save offline (sync `expense_claim` CREATE / UPDATE whole
 * draft), submit / withdraw (ACTION). Policy hints (cap, receipt, distance) never block a draft; the server flags.
 */
export default function ClaimRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewExpenses(s.bootstrap));
  return (
    <ModuleGate module="expenses">
      <AllowedGate allowed={allowed} title={t('expenses.title')}>
        <Claim />
      </AllowedGate>
    </ModuleGate>
  );
}

function Claim() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const params = useLocalSearchParams<{ id: string }>();
  const isNew = params.id === 'new';
  const [claimId, setClaimId] = useState<string | null>(isNew ? null : String(params.id));
  const boot = useApp((s) => s.bootstrap);
  const wf = boot?.workflows?.expense_claim;
  const canWrite = canSubmitExpenses(boot);
  const today = useOrgToday();
  const stored = useLocalQuery(async () => (claimId ? actions.fieldRecordWithSync('expense_claim', claimId) : null), [claimId]);
  const record = stored.data?.row?.record ?? null;
  const claim = record ? parseWith(expenseClaimSchema, record) : null;

  /**
   * Review 2 #6: `base` = the stored copy this edit started from (its version and custom values), autosaved with the
   * draft. The custom-field difference is taken against it and the save carries its version, so a value added on the
   * web meanwhile is a visible conflict, never erased.
   */
  const [draft, setDraftState] = useState<{ title: string; periodFrom: string; periodTo: string; items: Item[]; customData?: Record<string, unknown>; base?: ClaimBase } | null>(null);
  // P10 §3.3: claim custom fields (target `claim`), autosaved with the draft, validated by the engine before a save.
  const customFields = useClaimCustomFields();
  const [customErrors, setCustomErrors] = useState(false);
  const first = useFirstError();
  const [files, setFilesState] = useState<NewFileRef[]>([]);
  const [restored, setRestored] = useState(false);
  // Review M5: the editable copy and its receipts are autosaved (an app kill while the camera is open loses nothing).
  const dKey = draftKey('expense', 'claim', claimId ?? 'new');
  const snapshot = useMemo(() => (draft ? { values: draft as unknown as Record<string, unknown>, files } : null), [draft, files]);
  const autosave = useDraftAutosave(dKey, snapshot, !!draft);
  const setDraft = (d: NonNullable<typeof draft>) => {
    autosave.touch();
    setDraftState(d);
  };
  const setFiles = (f: NewFileRef[]) => {
    autosave.touch();
    setFilesState(f);
  };
  const [editing, setEditing] = useState<Item | null>(null);
  const [picker, setPicker] = useState<'from' | 'to' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // The form starts from the stored claim (or an empty month-to-date claim) once, then holds the person's edits.
  const seeding = useRef(false);
  useEffect(() => {
    if (draft || seeding.current || (!isNew && stored.loading)) return;
    seeding.current = true;
    void (async () => {
      const saved = await actions.loadDraft(dKey).catch(() => null);
      if (saved && Array.isArray(saved.values.items)) {
        setDraftState(saved.values as unknown as NonNullable<typeof draft>);
        setFilesState(saved.files);
        setRestored(true);
        return;
      }
      const items = expenseItemsOf(record).map((i) => ({ ...i, description: i.description ?? undefined, distanceKm: i.distanceKm ?? undefined, customerId: i.customerId ?? undefined, visitId: i.visitId ?? undefined }));
      const base = stored.data?.row ? { version: stored.data.row.version ?? null, customData: storedCustom(record) } : undefined;
      setDraftState({ title: claim?.title ?? '', periodFrom: claim?.periodFrom || `${today.slice(0, 8)}01`, periodTo: claim?.periodTo || today, items, customData: storedCustom(record), ...(base ? { base } : {}) });
    })();
  }, [draft, isNew, stored.loading, record, claim, today, dKey, stored.data?.row]);

  const policy = useCachedRead(() => actions.expensePolicy(draft?.periodTo ?? today), [draft?.periodTo ?? today]);
  const masters = useMasters(useMemo(() => [MASTER_LIST.expenseType], []));
  const types: ExpenseTypePolicy[] = policy.data?.types.length
    ? policy.data.types
    : masters.values(MASTER_LIST.expenseType).map((v) => ({
        typeCode: v.code, labels: v.labels as Record<string, string>, distanceBased: v.metadata?.distanceBased === true, receiptRequired: v.metadata?.receiptRequired === true,
        policyCode: null, period: null, capAmount: null, ratePerKm: null, receiptRequiredAbove: null, distanceTolerancePct: null,
      }));
  const typeOf = (code: string) => types.find((x) => x.typeCode === code);
  const currency = claim?.currency ?? policy.data?.currency ?? parseOrgSettings(boot?.orgSettings)?.currency ?? null;

  const status = claim?.status ?? '';
  const sync = stored.data?.sync ?? null;
  // §11.10 M3: the server refused an extra field (customData.<key>): the claim stays; its fields show what is missing.
  const customRefused = sync?.status === 'FAILED' && validationIssues(new ApiError((sync.lastErrorCode ?? '') as never, '', false, sync.lastErrorDetails ?? undefined)).some((i) => i.path.startsWith('customData.'));
  const editable = canWrite && (!status || status === initialState(wf ?? { states: [], transitions: [] })?.code) && !(sync?.waitingAction === 'submit');
  const available = claim && !sync?.waitingAction ? claimActions(claimActionsOf(record), wf, status, PHONE_CLAIM_ACTIONS) : [];
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const header = <ScreenHeader title={isNew && !claimId ? t('expenses.new') : (claim?.number ?? t('expenses.claim'))} onBack={goBack} backTestID="claim-back" />;

  if ((!isNew && stored.loading && !stored.data) || !draft) return <Screen header={header}><Loading /></Screen>;
  if (!isNew && !claim && !stored.loading) return <Screen header={header} testID="claim-missing"><Empty icon="receipt" message={t('expenses.notOnPhone')} /></Screen>;

  const total = claimTotal(draft.items);
  const save = async (): Promise<string | null> => {
    setFormError(null);
    const custom = draft.customData ?? {};
    const baseCustom = draft.base ? draft.base.customData : storedCustom(record);
    // Review 2 #6: the fields are still opening — wait (the custom values would not be sent).
    if (customFields.status === 'loading') {
      setFormError(t('expenses.customLoading'));
      return null;
    }
    if (customFields.status === 'ready' && validateForm(customFields.schema, custom, { today, masters: customFields.masters, years: { previous: draft.base?.version != null ? (baseCustom ?? {}) : {} } }).length) {
      setCustomErrors(true);
      first.show();
      setFormError(t('expenses.customFix'));
      return null;
    }
    setBusy('save');
    try {
      const used = new Set(draft.items.flatMap((i) => i.receiptFileIds));
      const customData = customFields.status === 'ready' ? claimCustomPatch(customFields.schema, custom, baseCustom) : undefined;
      const id = await actions.saveExpenseDraft(
        claimId, { title: draft.title, periodFrom: draft.periodFrom, periodTo: draft.periodTo, items: draft.items, ...(customData ? { customData } : {}) }, files.filter((f) => used.has(f.id)),
        draft.base ? { baseVersion: draft.base.version } : {},
      );
      // Review 2 #6: custom values typed while their fields could not be shown were not sent: they stay as a draft.
      const unsent = customFields.status !== 'ready' && JSON.stringify(custom) !== JSON.stringify(baseCustom);
      // The next save starts from what was just queued (the local copy now holds it).
      const next = { ...draft, base: undefined };
      setFilesState([]);
      if (unsent) {
        setDraft(next);
      } else {
        await autosave.clear();
        setDraftState(next);
        setRestored(false);
      }
      setClaimId(id);
      return id;
    } catch (e) {
      setFormError(e instanceof FieldOpError ? t(`expenses.err.${e.code}`) : errorText(e));
      return null;
    } finally {
      setBusy(null);
    }
  };
  const act = (action: (typeof PHONE_CLAIM_ACTIONS)[number]) => {
    const run = async () => {
      if (action === 'submit' && !draft.items.length) {
        setFormError(t('expenses.err.EMPTY'));
        return;
      }
      const id = editable ? await save() : claimId;
      if (!id) return;
      setBusy(action);
      try {
        await actions.expenseAction(id, action);
      } catch (e) {
        // Review M5: a refused action is shown, never swallowed.
        setFormError(errorText(e));
      } finally {
        setBusy(null);
      }
    };
    Alert.alert(t(`expenses.confirm.${action}.title`), t(`expenses.confirm.${action}.body`, { total: formatMoney(total, currency, i18n.language) }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t(`expenses.action.${action}`), onPress: () => void run() },
    ]);
  };

  return (
    <Screen testID="claim-screen" header={header} firstError={first}>
      {claim ? (
        <Card testID="claim-summary">
          <Row style={{ flexWrap: 'wrap' }}>
            {status ? <StatusPill code={status} labels={claim.statusLabels} category={claim.statusCategory} testID="claim-status" /> : null}
            {claim.violationCount ? <Pill tone="warning" icon="warning" label={t('expenses.violations', { count: claim.violationCount })} /> : null}
          </Row>
          {claim.decisionComment ? (
            <Body muted testID="claim-decision">{claim.decidedByName ? t('correction.decision', { name: claim.decidedByName, comment: claim.decisionComment }) : claim.decisionComment}</Body>
          ) : null}
          {claim.approvedAmount != null ? <Fact label={t('expenses.approved')} value={formatMoney(claim.approvedAmount, currency, i18n.language)} /> : null}
          <RecordSyncState sync={sync} actionLabel={(a) => t(`expenses.action.${a}`, { defaultValue: a })} testID="claim-sync" />
          {/* Code review 3 B2: a refused submit is not pending — the claim is editable and is submitted again. */}
          {sync?.refusedAction === 'submit' ? <Body testID="claim-submit-again">{t('expenses.submitAgain')}</Body> : null}
        </Card>
      ) : null}

      {editable ? (
        <>
          <TextField testID="claim-title" label={t('expenses.titleLabel')} maxLength={200} value={draft.title} onChangeText={(v) => setDraft({ ...draft, title: v })} />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <DateBox testID="claim-from" title={t('expenses.from')} value={draft.periodFrom} onPress={() => setPicker('from')} />
            <DateBox testID="claim-to" title={t('expenses.to')} value={draft.periodTo} onPress={() => setPicker('to')} />
          </View>
        </>
      ) : (
        <Card>
          {claim?.title ? <Body>{claim.title}</Body> : null}
          <Body muted>{t('expenses.period', { from: formatDate(draft.periodFrom, i18n.language), to: formatDate(draft.periodTo, i18n.language) })}</Body>
        </Card>
      )}

      <ClaimCustomFields
        state={customFields}
        values={editable ? (draft.customData ?? {}) : storedCustom(record)}
        previous={draft.base ? (draft.base.version != null ? draft.base.customData : {}) : storedCustom(record)}
        readOnly={!editable}
        showErrors={customErrors || customRefused}
        today={today}
        onChange={(k, v) => setDraft({ ...draft, customData: { ...(draft.customData ?? {}), [k]: v } })}
      />

      <SectionLabel text={t('expenses.itemsTitle')} />
      {!draft.items.length ? <Body muted testID="claim-no-items">{t('expenses.noItems')}</Body> : null}
      {draft.items.map((it, n) => {
        const hints = itemHints({ amount: it.amount, distanceKm: it.distanceKm ?? null, receiptFileIds: it.receiptFileIds }, typeOf(it.typeCode));
        return (
          <Card key={it.id} testID={`claim-item-${n}`} onPress={editable ? () => setEditing(it) : undefined} accessibilityLabel={label(typeOf(it.typeCode)?.labels, i18n.language, it.typeCode)}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Body>{label(typeOf(it.typeCode)?.labels, i18n.language, it.typeCode)}</Body>
              <Body>{formatMoney(it.amount, currency, i18n.language)}</Body>
            </Row>
            <Body muted>
              {formatDate(it.date, i18n.language)}
              {it.distanceKm != null ? ` · ${t('expenses.km', { km: it.distanceKm })}` : ''}
              {it.receiptFileIds.length ? ` · ${t('expenses.receipts', { count: it.receiptFileIds.length })}` : ''}
            </Body>
            {it.description ? <Body muted>{it.description}</Body> : null}
            {hints.length ? (
              <Row style={{ flexWrap: 'wrap' }}>
                {hints.map((h) => <Pill key={h} tone="warning" icon="warning" testID={`claim-item-${n}-hint-${h}`} label={t(`expenses.hint.${h}`)} />)}
              </Row>
            ) : null}
          </Card>
        );
      })}
      {editable && draft.items.length < EXPENSE_LIMITS.items ? (
        <Button
          testID="claim-add-item"
          variant="secondary"
          icon="add"
          title={t('expenses.addItem')}
          onPress={() => setEditing({ id: uuid(), typeCode: types[0]?.typeCode ?? '', date: today < draft.periodTo ? today : draft.periodTo, amount: 0, receiptFileIds: [] })}
        />
      ) : null}
      <Card testID="claim-total">
        <Fact label={t('expenses.total')} value={formatMoney(total, currency, i18n.language)} />
      </Card>
      <AsOfNotice testID="claim-policy-as-of" fetchedAt={policy.fetchedAt} error={policy.error} />
      {!policy.data && !types.length ? <InfoNotice testID="claim-no-policy" title={t('expenses.noTypes')} /> : null}
      {restored ? <InfoNotice testID="claim-draft-restored" title={t('forms.draft.restored')} /> : null}
      {formError ? <Body testID="claim-error">{formError}</Body> : null}
      <FirstErrorLine first={first} testID="claim-first-error" />

      {editable ? <Button testID="claim-save" variant="secondary" title={t('expenses.saveDraft')} loading={busy === 'save'} onPress={() => void save()} /> : null}
      {(claimId ? available : editable ? ['submit'] : []).map((a) => (
        <Button key={a} testID={`claim-action-${a}`} variant={a === 'submit' ? 'primary' : 'ghost'} title={t(`expenses.action.${a}`, { defaultValue: a })} loading={busy === a} onPress={() => act(a as (typeof PHONE_CLAIM_ACTIONS)[number])} />
      ))}

      {editing ? (
        <ItemSheet
          item={editing}
          types={types}
          claimFrom={draft.periodFrom}
          claimTo={draft.periodTo}
          today={today}
          files={files}
          onFiles={setFiles}
          onClose={() => setEditing(null)}
          onRemove={() => {
            setDraft({ ...draft, items: draft.items.filter((x) => x.id !== editing.id) });
            setEditing(null);
          }}
          onSave={(it) => {
            const exists = draft.items.some((x) => x.id === it.id);
            setDraft({ ...draft, items: exists ? draft.items.map((x) => (x.id === it.id ? it : x)) : [...draft.items, it] });
            setEditing(null);
          }}
        />
      ) : null}

      <DatePickerSheet
        testID="claim-date-picker"
        visible={picker !== null}
        title={picker === 'to' ? t('expenses.to') : t('expenses.from')}
        value={picker === 'to' ? draft.periodTo : draft.periodFrom}
        today={today}
        lang={i18n.language}
        min={picker === 'to' ? draft.periodFrom : undefined}
        max={today}
        clearable={false}
        onClose={() => setPicker(null)}
        onPick={(v) => {
          if (v && picker === 'from') setDraft({ ...draft, periodFrom: v, periodTo: v > draft.periodTo ? v : draft.periodTo });
          else if (v && picker === 'to') setDraft({ ...draft, periodTo: v });
          setPicker(null);
        }}
      />
    </Screen>
  );
}

/** The claim's stored custom values (the server's record, or the local copy of a queued draft). */
type ClaimBase = { version: number | null; customData: Record<string, unknown> };

function storedCustom(record: Record<string, unknown> | null): Record<string, unknown> {
  const c = record?.customData;
  return c && typeof c === 'object' && !Array.isArray(c) ? (c as Record<string, unknown>) : {};
}

function DateBox({ testID, title, value, onPress }: { testID: string; title: string; value: string; onPress: () => void }) {
  const theme = useTheme();
  const { i18n } = useTranslation();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${title}: ${formatDate(value, i18n.language)}`} onPress={onPress}
      style={{ flex: 1, minHeight: TOUCH_MIN + 6, borderWidth: 1.5, borderColor: theme.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: theme.surface, gap: 2 }}>
      <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{title}</Text>
      <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{formatDate(value, i18n.language)}</Text>
    </Pressable>
  );
}

function ItemSheet({ item, types, claimFrom, claimTo, today, files, onFiles, onClose, onSave, onRemove }: {
  item: Item; types: ExpenseTypePolicy[]; claimFrom: string; claimTo: string; today: string; files: NewFileRef[]; onFiles: (f: NewFileRef[]) => void;
  onClose: () => void; onSave: (it: Item) => void; onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const online = useApp((s) => s.online);
  const [it, setIt] = useState<Item>(item);
  const [amountText, setAmountText] = useState(item.amount ? String(item.amount) : '');
  const [kmText, setKmText] = useState(item.distanceKm != null ? String(item.distanceKm) : '');
  const [picker, setPicker] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const type = types.find((x) => x.typeCode === it.typeCode);
  const receipts = files.filter((f) => it.receiptFileIds.includes(f.id));
  const kept = it.receiptFileIds.filter((id) => !files.some((f) => f.id === id));

  const setKm = (txt: string) => {
    setKmText(txt);
    const km = Number(txt.replace(',', '.'));
    const amt = Number.isFinite(km) ? distanceAmount(km, type?.ratePerKm) : null;
    if (amt != null) setAmountText(String(amt));
  };
  const fillTracked = async () => {
    setFetching(true);
    const r = await actions.expenseDistance(it.date);
    setFetching(false);
    const d = r.cached?.data;
    if (d?.distanceKm != null) setKm(String(d.distanceKm));
    else setErr(t('expenses.noTrackedDistance'));
  };
  const done = () => {
    const amount = Number(amountText.replace(',', '.'));
    const km = kmText.trim() ? Number(kmText.replace(',', '.')) : null;
    if (!it.typeCode) return setErr(t('expenses.err.type'));
    if (!Number.isFinite(amount) || amount <= 0 || amount > EXPENSE_LIMITS.maxAmount) return setErr(t('expenses.err.amount'));
    if (km != null && (!Number.isFinite(km) || km < 0 || km > EXPENSE_LIMITS.maxDistanceKm)) return setErr(t('expenses.err.km'));
    onSave({ ...it, amount, distanceKm: km ?? undefined });
  };
  const hints = itemHints({ amount: Number(amountText) || 0, distanceKm: kmText ? Number(kmText) : null, receiptFileIds: it.receiptFileIds }, type);

  return (
    <Sheet
      visible
      title={t('expenses.itemTitle')}
      onClose={onClose}
      testID="claim-item-sheet"
      footer={
        <>
          <Button testID="claim-item-remove" variant="ghost" title={t('expenses.removeItem')} onPress={onRemove} style={{ flexGrow: 1 }} />
          <Button testID="claim-item-done" title={t('expenses.itemDone')} onPress={done} style={{ flexGrow: 1 }} />
        </>
      }
    >
      <Choice label={t('expenses.type')} testIDPrefix="claim-item-type" value={it.typeCode || null} onChange={(v) => setIt({ ...it, typeCode: v })} options={types.map((x) => ({ value: x.typeCode, label: label(x.labels, i18n.language, x.typeCode) }))} />
      <DateBox testID="claim-item-date" title={t('expenses.date')} value={it.date} onPress={() => setPicker(true)} />
      {type?.distanceBased ? (
        <>
          <TextField testID="claim-item-km" label={t('expenses.distance')} keyboardType="decimal-pad" value={kmText} onChangeText={setKm} />
          {type.ratePerKm != null ? <Body muted>{t('expenses.rate', { rate: formatMoney(type.ratePerKm, null, i18n.language) })}</Body> : null}
          <Button testID="claim-item-tracked" variant="secondary" icon="route" title={online ? t('expenses.useTracked') : t('expenses.trackedOffline')} disabled={!online} loading={fetching} onPress={() => void fillTracked()} />
        </>
      ) : null}
      <TextField testID="claim-item-amount" label={t('expenses.amount')} keyboardType="decimal-pad" value={amountText} onChangeText={setAmountText} />
      {type?.capAmount != null ? <Body muted>{t('expenses.cap', { cap: formatMoney(type.capAmount, null, i18n.language), period: t(`expenses.capPeriod.${type.period ?? 'PER_ITEM'}`, { defaultValue: '' }) })}</Body> : null}
      <TextField testID="claim-item-description" label={t('expenses.description')} maxLength={500} value={it.description ?? ''} onChangeText={(v) => setIt({ ...it, description: v })} />
      <EvidenceStrip
        testID="claim-item-receipts"
        label={t('expenses.receiptsLabel')}
        required={!!type?.receiptRequired}
        files={receipts}
        onChange={(next) => {
          onFiles([...files.filter((f) => !it.receiptFileIds.includes(f.id)), ...next]);
          setIt({ ...it, receiptFileIds: [...kept, ...next.map((f) => f.id)] });
        }}
        request={{ purpose: 'EXPENSE_RECEIPT', parentType: 'expense_item', parentId: it.id }}
        sources={['camera', 'library', 'document']}
        max={EXPENSE_LIMITS.receiptsPerItem - kept.length}
      />
      {kept.length ? <Body muted>{t('expenses.keptReceipts', { count: kept.length })}</Body> : null}
      {hints.map((h) => <Pill key={h} tone="warning" icon="warning" testID={`claim-item-hint-${h}`} label={t(`expenses.hint.${h}`)} />)}
      {err ? <Body testID="claim-item-error">{err}</Body> : null}
      <DatePickerSheet
        testID="claim-item-date-picker"
        visible={picker}
        title={t('expenses.date')}
        value={it.date}
        today={today}
        lang={i18n.language}
        min={claimFrom}
        max={claimTo < today ? claimTo : today}
        clearable={false}
        onClose={() => setPicker(false)}
        onPick={(v) => {
          if (v) setIt({ ...it, date: v });
          setPicker(false);
        }}
      />
    </Sheet>
  );
}
