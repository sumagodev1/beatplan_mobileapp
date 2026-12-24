import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { actions, repos, useApp } from '../core/app';
import { masterOptions, migrate } from '../core/forms/engine';
import type { FormSchema, FormValues, MasterOption } from '../core/forms/types';
import { Body, Loading, SectionLabel } from './components';
import { FormRenderer, masterKeysOf } from './forms/FormRenderer';
import { spacing } from './theme';

/**
 * P10 §3.3 — expense claim custom fields (custom_field_schemas target `claim`; the server validates them on every claim
 * write as `customData`, paths `customData.<field>`). The published schema is stored offline with the configuration
 * version, like the customer's.
 */
export type ClaimFieldsState =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'unavailable' }
  | { status: 'ready'; schema: FormSchema; masters: Record<string, MasterOption[]> };

export function useClaimCustomFields(): ClaimFieldsState {
  const online = useApp((s) => s.online);
  const cv = useApp((s) => s.bootstrap?.tenant.configVersion ?? null);
  const [state, setState] = useState<ClaimFieldsState>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const got = await actions.customFieldsFor('claim');
        if (!alive) return;
        if (!got) return setState({ status: online ? 'none' : 'unavailable' });
        const schema = migrate(got.schema);
        if (!(schema.fields ?? []).length) return setState({ status: 'none' });
        const masters: Record<string, MasterOption[]> = {};
        for (const key of masterKeysOf(schema)) masters[key] = masterOptions(await repos.masters.list(key, { includeInactive: true }));
        if (alive) setState({ status: 'ready', schema, masters });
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

/**
 * The `customData` to send: changed / set values, and `null` for a stored key the person cleared (the server merges
 * over the stored values; null clears a key). Keys outside the schema are left as stored.
 */
export function claimCustomPatch(schema: FormSchema, values: FormValues, stored: FormValues): Record<string, unknown> {
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  const out: Record<string, unknown> = {};
  for (const f of schema.fields) {
    if (f.type === 'section' || f.type === 'calculated') continue;
    const v = values[f.key];
    if (!empty(v)) out[f.key] = v;
    else if (!empty(stored[f.key])) out[f.key] = null;
  }
  return out;
}

export function ClaimCustomFields({ state, values, onChange, readOnly, showErrors, today, previous }: {
  state: ClaimFieldsState; values: FormValues; onChange: (key: string, v: unknown) => void; readOnly: boolean; showErrors: boolean; today: string;
  /** Phase 11: the stored answers (a stored odd date is no new answer). */
  previous?: FormValues;
}) {
  const { t } = useTranslation();
  if (state.status === 'loading') return <Loading variant="list" count={1} />;
  if (state.status === 'unavailable') return <Body muted testID="claim-custom-unavailable">{t('expenses.customOffline')}</Body>;
  if (state.status !== 'ready') return null;
  return (
    <View testID="claim-custom-section" style={{ gap: spacing.sm }}>
      <SectionLabel text={t('expenses.customTitle')} />
      <FormRenderer schema={state.schema} values={values} masters={state.masters} showErrors={showErrors} readOnly={readOnly} today={today} testIDPrefix="claim-custom" previous={previous} onChange={onChange} />
    </View>
  );
}
