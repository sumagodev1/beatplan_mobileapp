import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, visitFormDraftKey } from '../core/app';
import type { VisitFormWire } from '../core/fieldwork/visitWire';
import type { FormSchema, FormValues } from '../core/forms/types';
import type { PublishedFormView } from '../core/records/reads';
import { Body, Button, Row } from './components';
import { FormRenderer } from './forms/FormRenderer';
import { formErrors, parseSchema, useFormSession, useSchemaMasters } from './forms/formSession';
import { pickLabel } from './forms/formText';
import { FormFilesProvider } from './forms/mediaFields';
import { useLocalQuery } from './hooks';
import { InfoNotice } from './moduleGate';
import { spacing, useTheme } from './theme';

/**
 * P10-B1 — the visit purpose's form inside Complete (PHASE10 §3.3). The published copy on the phone is rendered with
 * the shared engine, autosaved as its own draft (`visit:form:<visitId>:<formKey>`, restored after an app kill) and sent with the
 * completion as `form { formKey, formVersion, values }`. Its files (purpose FORM_FILE, parent the visit) upload after
 * the completion op. KPI fields such as `orderValue` / `collectionAmount` and QR codes are ordinary fields of that form
 * (the server's KPIs read the submission's values), so the phone adds no fields of its own.
 */
export type VisitFormNeed = { key: string; required: boolean };
type Status = 'NONE' | 'LOADING' | 'READY' | 'NOT_CACHED' | 'UNAVAILABLE';

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Only the schema's own top-level fields are sent (a draft from an older form version may hold removed keys). */
export function visitFormValues(schema: FormSchema, values: FormValues): FormValues {
  const keys = new Set(schema.fields.filter((f) => f.type !== 'section').map((f) => f.key));
  return Object.fromEntries(Object.entries(values).filter(([k, v]) => keys.has(k) && !isEmpty(v)));
}

export function useVisitForm(visitId: string, need: VisitFormNeed | null, active: boolean, today: string) {
  const q = useLocalQuery(async () => (need && active ? actions.visitForm(need.key) : null), [need?.key, active]);
  const fresh: PublishedFormView | null = q.data?.status === 'READY' ? q.data.form : null;
  // Review 2 #13: the version opened is held until Complete closes (a newer one published meanwhile never replaces the
  // form under the person's fingers; its answers would be dropped without notice). Derived state, set while rendering.
  const [held, setHeld] = useState<{ key: string; form: PublishedFormView } | null>(null);
  if (active && need && fresh && held?.key !== need.key) setHeld({ key: need.key, form: fresh });
  else if (!active && held) setHeld(null);
  const form: PublishedFormView | null = active && need && held?.key === need.key ? held.form : null;
  const schema = useMemo(() => (form ? parseSchema(form.schema) : null), [form]);
  const masters = useSchemaMasters(schema);
  const session = useFormSession({
    // Review 2 #13: the key names the form (another form of the same version never gets these answers).
    draftKey: visitFormDraftKey(visitId, need?.key ?? ''),
    legacyKey: visitFormDraftKey(visitId, null),
    initial: {},
    purpose: 'FORM_FILE',
    parentType: 'visit',
    enabled: active && !!schema,
    version: form?.version ?? null,
  });
  const status: Status = !need ? 'NONE' : form ? (schema ? 'READY' : 'NOT_CACHED') : q.loading ? 'LOADING' : q.data?.status === 'READY' ? 'LOADING' : (q.data?.status ?? (q.error ? 'NOT_CACHED' : 'LOADING'));
  const filled = !!schema && Object.keys(visitFormValues(schema, session.values)).length > 0;
  /** Errors that block Complete: a required form, or an optional one the person started filling. */
  const errors = useCallback(() => (schema && (need?.required || filled) ? formErrors(schema, session.values, today, masters) : []), [schema, need?.required, filled, session.values, today, masters]);
  /** What goes on the wire (null = nothing to send: optional and untouched). */
  const wire = useCallback((): VisitFormWire | null => (schema && form && (need?.required || filled) ? { formKey: form.key, formVersion: form.version, values: visitFormValues(schema, session.values) } : null), [schema, form, need?.required, filled, session.values]);
  /**
   * Review 2 #4: still opening — the form (any, required or not) or its draft is not on screen yet. Complete waits: a
   * required form would go missing (EVIDENCE_REQUIRED), and saved answers could not be sent.
   */
  const opening = !!need && (status === 'LOADING' || (status === 'READY' && !session.ready));
  /** A required form that is not ready to send blocks Complete (the server would refuse EVIDENCE_REQUIRED form). */
  const blocked = !!need?.required && !(status === 'READY' && session.ready);
  return { need, status, form, schema, masters, session, newer: !!form && ((q.data?.status === 'READY' && q.data.newer) || (!!fresh && fresh.version > form.version)), retry: q.reload, errors, wire, blocked, opening, filled };
}
export type VisitFormState = ReturnType<typeof useVisitForm>;

export function VisitFormSection({ state, showErrors, today, online }: { state: VisitFormState; showErrors: boolean; today: string; online: boolean }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const { need, status, form, schema, masters, session } = state;
  if (!need || status === 'NONE') return null;
  const title = form ? pickLabel(form.labels, i18n.language) || t('visitForm.title') : t('visitForm.title');
  const tag = need.required ? t('media.required') : t('visitForm.optional');
  if (status === 'LOADING' || (status === 'READY' && !session.ready)) return <Body testID="visit-form-loading" muted>{t('visitForm.loading')}</Body>;
  if (status === 'NOT_CACHED' || status === 'UNAVAILABLE') {
    const body = status === 'UNAVAILABLE' ? t('visitForm.unavailable') : online ? t('visitForm.notCachedOnline') : t('visitForm.notCachedOffline');
    return (
      <View testID={`visit-form-${status === 'UNAVAILABLE' ? 'unavailable' : 'not-cached'}`} style={{ gap: spacing.xs }}>
        <InfoNotice testID="visit-form-notice" title={`${t('visitForm.title')} · ${tag}`} body={`${body} ${need.required ? t('visitForm.cannotComplete') : t('visitForm.canSkip')}`} />
        {status === 'NOT_CACHED' ? <Button testID="visit-form-retry" variant="secondary" icon="refresh" title={t('common.retry')} onPress={() => void state.retry()} /> : null}
      </View>
    );
  }
  if (!schema) return null;
  return (
    <View testID="visit-form-section" style={{ gap: spacing.sm }}>
      <Body style={{ fontWeight: '700' }}>{`${title} · ${tag}`}</Body>
      {/* Sim run 2 L4: "connect" only while offline; online the update failed — said so, with a retry. */}
      {state.newer ? (
        <Row style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <Body testID="visit-form-older-copy" style={{ color: theme.warning, flexShrink: 1 }}>{t(online ? 'visitForm.olderCopyOnline' : 'visitForm.olderCopy')}</Body>
          {online ? <Button testID="visit-form-update" variant="ghost" icon="refresh" title={t('common.retry')} onPress={() => void state.retry()} /> : null}
        </Row>
      ) : null}
      {session.restored && session.staleBase ? <InfoNotice testID="visit-form-version-changed" title={t('visitForm.versionChanged')} body={t('visitForm.versionChangedBody')} /> : null}
      <FormFilesProvider value={session.fileCtx}>
        <FormRenderer schema={schema} values={session.values} onChange={session.set} masters={masters} showErrors={showErrors} today={today} testIDPrefix="visit-form" />
      </FormFilesProvider>
    </View>
  );
}
