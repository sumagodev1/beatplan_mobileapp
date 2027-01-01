/**
 * Shared customer UI (PHASE7 §8): master labels, the verification badge and the duplicate sheet used by both the
 * add / edit screen (offline pre-check) and the Sync centre (server DUPLICATE_SUSPECTED) — one dialog, same choices.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../core/app';
import { masterOptions, migrate } from '../core/forms/engine';
import type { FormSchema, MasterOption } from '../core/forms/types';
import { masterKeysOf } from './forms/FormRenderer';
import { label } from '../core/workflow/workflow';
import type { Customer, MasterValue } from '../core/db/models';
import { verificationTone } from '../core/customers/record';
import { selectableCandidateIds, type DuplicateCandidate } from '../core/customers/duplicates';
import { formatDistance } from '../i18n';
import { Body, Button, Card, Choice, Pill, Row } from './components';
import { useLocalQuery } from './hooks';
import { Sheet } from './forms/pickers';
import { font, spacing, useTheme } from './theme';
import { MASTER_LIST } from '../core/masterLists';

/** Master lists a customer screen shows (seed list keys, PHASE7 §0). */
export const CUSTOMER_LISTS = [
  MASTER_LIST.customerCategory, MASTER_LIST.customerType, MASTER_LIST.customerClass, MASTER_LIST.priority, MASTER_LIST.visitFrequency, MASTER_LIST.duplicateOverrideReason,
] as const;
export type CustomerList = (typeof CUSTOMER_LISTS)[number];

/** Master values of several lists (inactive included, so stored codes still get their label). */
export function useMasters(keys: readonly string[]) {
  const joined = keys.join('|');
  const q = useLocalQuery(async () => {
    const out: Record<string, MasterValue[]> = {};
    for (const k of joined.split('|').filter(Boolean)) out[k] = await repos.masters.list(k, { includeInactive: true });
    return out;
  }, [joined]);
  const { i18n } = useTranslation();
  const labelOf = useCallback(
    (list: string, code: string | null | undefined): string | null => {
      if (!code) return null;
      const m = q.data?.[list]?.find((v) => v.code === code);
      return m ? label(m.labels, i18n.language, code) : code;
    },
    [q.data, i18n.language],
  );
  /** As labelOf, but null for a code without a name on this phone. */
  const nameOf = useCallback((list: string, code: string | null | undefined): string | null => {
    const m = code ? q.data?.[list]?.find((v) => v.code === code) : undefined;
    return (m && label(m.labels, i18n.language)) || null;
  }, [q.data, i18n.language]);
  /** Active values as chip options. */
  const options = useCallback(
    (list: string) => (q.data?.[list] ?? []).filter((v) => v.active !== false).map((v) => ({ value: v.code, label: label(v.labels, i18n.language, v.code) })),
    [q.data, i18n.language],
  );
  const values = useCallback((list: string) => (q.data?.[list] ?? []).filter((v) => v.active !== false), [q.data]);
  return { ...q, labelOf, nameOf, options, values };
}

/** "Pending verification" / "Verified" / "Rejected" badge (workflow state label when the server sends one). */
export function VerificationBadge({ customer, showVerified = false }: { customer: Pick<Customer, 'verificationStatus' | 'verificationLabels'>; showVerified?: boolean }) {
  const { t, i18n } = useTranslation();
  const tone = verificationTone(customer);
  if (!tone || (tone === 'verified' && !showVerified)) return null;
  // Review M4: saved on the phone, state not named by the server yet → "waiting for the server" (never a made-up code).
  const fallback = !customer.verificationStatus ? t('customers.verification.awaiting') : t(`customers.verification.${tone}`);
  const text = customer.verificationLabels ? label(customer.verificationLabels, i18n.language, fallback) : fallback;
  const map = { pending: ['warning', 'pending'], verified: ['success', 'shield'], rejected: ['danger', 'error'] } as const;
  const [pillTone, icon] = map[tone];
  return <Pill testID={`verification-${tone}`} label={text} tone={pillTone} icon={icon} />;
}

export type DuplicateChoice = { kind: 'USE_EXISTING'; existingId: string } | { kind: 'CREATE_WITH_REASON'; reason: string; candidateIds: string[] };

/**
 * Possible duplicates (offline pre-check or the server's answer). "Use this one" per candidate, or "Create anyway"
 * with a reason from the tenant master `duplicate_override_reason`. Nothing is lost: cancelling keeps the form / the
 * queued item as it is.
 */
export function DuplicateSheet({ visible, candidates, onChoose, onClose, source, laterEdits = 0 }: {
  visible: boolean;
  candidates: DuplicateCandidate[];
  onChoose: (c: DuplicateChoice) => void;
  onClose: () => void;
  /** `phone` = found on this phone (pre-check); `server` = the server's answer. */
  source: 'phone' | 'server';
  /**
   * Review M1: unsent later changes of this local record (edits after the refused create). "Use this one" discards
   * them, so the sheet says so and asks again before choosing.
   */
  laterEdits?: number;
}) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const masters = useMasters(useMemo(() => [MASTER_LIST.duplicateOverrideReason], []));
  const [reason, setReason] = useState<string | null>(null);
  const [showReason, setShowReason] = useState(false);
  const [confirmUse, setConfirmUse] = useState<string | null>(null);
  const reasons = masters.options(MASTER_LIST.duplicateOverrideReason);
  const hidden = candidates.filter((c) => c.outOfScope);
  /** What the out-of-scope candidates matched on (null = none of them). */
  const hiddenMatches = hidden.length ? [...new Set(hidden.flatMap((c) => c.matchedOn))] : null;
  const close = () => {
    setReason(null);
    setShowReason(false);
    setConfirmUse(null);
    onClose();
  };
  const chooseExisting = (id: string) => {
    if (laterEdits > 0 && confirmUse !== id) return setConfirmUse(id);
    setConfirmUse(null);
    onChoose({ kind: 'USE_EXISTING', existingId: id });
  };
  const footer = showReason ? (
    <Button
      testID="duplicate-create-confirm"
      title={t('customers.dup.createConfirm')}
      disabled={!reason}
      onPress={() => {
        if (!reason) return;
        onChoose({ kind: 'CREATE_WITH_REASON', reason, candidateIds: selectableCandidateIds(candidates) });
        setReason(null);
        setShowReason(false);
      }}
      style={{ flexGrow: 1 }}
    />
  ) : (
    <Button testID="duplicate-create-anyway" variant="secondary" title={t('customers.dup.createAnyway')} onPress={() => setShowReason(true)} style={{ flexGrow: 1 }} />
  );
  return (
    <Sheet visible={visible} title={t('customers.dup.title')} onClose={close} testID="duplicate-sheet" footer={footer}>
      <Body>{t(source === 'server' ? 'customers.dup.server' : 'customers.dup.phone', { count: candidates.length })}</Body>
      {candidates.filter((c) => !c.outOfScope).map((c) => (
        <Card key={c.id} testID={`duplicate-candidate-${c.id}`}>
          <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{c.name || c.code || t('common.notAvailable')}</Text>
          <Row style={{ flexWrap: 'wrap' }}>
            {c.code && c.name ? <Pill label={c.code} /> : null}
            {c.matchedOn.map((m) => (
              <Pill key={m} tone="warning" label={t(`customers.dup.match.${m}`)} />
            ))}
            {c.distanceM !== null ? <Pill tone="info" icon="location" label={t('customers.dup.away', { distance: formatDistance(c.distanceM, i18n.language) })} /> : null}
          </Row>
          {confirmUse === c.id ? (
            <View testID="duplicate-use-warning" style={{ gap: spacing.sm }}>
              <Body>{t('customers.dup.laterEditsWarning', { count: laterEdits })}</Body>
              <Row>
                <Button testID="duplicate-use-back" variant="ghost" title={t('common.back')} onPress={() => setConfirmUse(null)} style={{ flex: 1 }} />
                <Button testID="duplicate-use-confirm" variant="danger" title={t('customers.dup.useExistingDiscard')} onPress={() => chooseExisting(c.id)} style={{ flex: 1 }} />
              </Row>
            </View>
          ) : (
            <Button testID={`duplicate-use-${c.id}`} variant="secondary" icon="check" title={t('customers.dup.useExisting')} onPress={() => chooseExisting(c.id)} />
          )}
        </Card>
      ))}
      {hiddenMatches ? (
        // Redacted by the server (outside my scope): said once, with only what matched; it cannot be picked.
        <Card testID="duplicate-candidate-hidden">
          <Row style={{ gap: spacing.sm }}>
            <Pill tone="neutral" icon="shield" label={t('customers.dup.hiddenTitle')} />
          </Row>
          <Body>{t('customers.dup.hidden')}</Body>
          {hiddenMatches.length ? (
            <Row style={{ flexWrap: 'wrap' }}>
              {hiddenMatches.map((m) => (
                <Pill key={m} tone="warning" label={t(`customers.dup.match.${m}`)} />
              ))}
            </Row>
          ) : null}
        </Card>
      ) : null}
      {showReason ? (
        <View style={{ gap: spacing.sm }}>
          {reasons.length ? (
            <Choice testIDPrefix="duplicate-reason" label={t('customers.dup.reason')} options={reasons} value={reason} onChange={setReason} />
          ) : (
            <Body muted testID="duplicate-no-reasons">{t('customers.dup.noReasons')}</Body>
          )}
          <Body muted>{t('customers.dup.reasonHelp')}</Body>
        </View>
      ) : null}
    </Sheet>
  );
}

export type CustomFieldsState =
  | { status: 'loading' }
  /** Nothing to show: no published fields (or none for this organization). */
  | { status: 'none' }
  /** Fields exist but this phone has no copy yet and is offline: values can be added later (DECISIONS). */
  | { status: 'unavailable' }
  | { status: 'ready'; schema: FormSchema; masters: Record<string, MasterOption[]>; version: number };

/**
 * Customer custom fields (PHASE6 §11.3, PHASE7 §8): the published schema (stored offline with the configuration
 * version) + the master options its fields use. Re-read when the configuration version or connectivity changes.
 */
export function useCustomerCustomFields(): CustomFieldsState {
  const online = useApp((s) => s.online);
  const cv = useApp((s) => s.bootstrap?.tenant.configVersion ?? null);
  const [state, setState] = useState<CustomFieldsState>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const got = await actions.customerCustomFields();
        if (!alive) return;
        if (!got) return setState({ status: online ? 'none' : 'unavailable' });
        const schema = migrate(got.schema);
        if (!(schema.fields ?? []).length) return setState({ status: 'none' });
        const masters: Record<string, MasterOption[]> = {};
        for (const key of masterKeysOf(schema)) masters[key] = masterOptions(await repos.masters.list(key, { includeInactive: true }));
        if (alive) setState({ status: 'ready', schema, masters, version: got.version });
      } catch {
        if (alive) setState({ status: 'none' });
      }
    })();
    return () => {
      alive = false;
    };
  }, [online, cv]);
  return state;
}
