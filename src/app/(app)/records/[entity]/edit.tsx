import { useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, draftKey, useApp, useOrgToday } from '../../../../core/app';
import { canUseRecords } from '../../../../core/authz';
import { entityRecordSchema, initialRecordState } from '../../../../core/records/reads';
import { InlineError } from '../../../../ui/authComponents';
import { Body, Button, ErrorView, Loading, Screen, ScreenHeader } from '../../../../ui/components';
import { InfoNotice, ModuleGate } from '../../../../ui/moduleGate';
import { FormRenderer } from '../../../../ui/forms/FormRenderer';
import { fieldLabelOf, formErrors, parseSchema, useFormSession, useSchemaMasters } from '../../../../ui/forms/formSession';
import { refusedFieldLabels } from '../../../../core/api/errorText';
import type { FormValues } from '../../../../core/forms/types';
import { ApiError } from '../../../../core/api/types';
import { FormFilesProvider } from '../../../../ui/forms/mediaFields';
import { useErrorText, useLocalQuery } from '../../../../ui/hooks';
import { AllowedGate } from '../../../../ui/permissionGate';
import { useEntity, useEntityText } from '../../../../ui/records';
import { useFirstError } from '../../../../ui/firstError';
import { spacing } from '../../../../ui/theme';

/**
 * New / edit record (PHASE10 §1.2 #35, §3.3): the entity's published schema in the shared renderer; photos, signatures
 * and files captured into the form; a draft autosaved every 2 s and restored after an app kill. Saving queues the
 * record (and its files) in the outbox — works offline for entities marked "works offline".
 */
export default function RecordEditRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseRecords(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('records.title')}>
        <RecordEdit />
      </AllowedGate>
    </ModuleGate>
  );
}

function RecordEdit() {
  const { t, i18n } = useTranslation();
  const { entity: key = '', id } = useLocalSearchParams<{ entity: string; id?: string }>();
  const online = useApp((s) => s.online);
  const today = useOrgToday();
  const errorText = useErrorText();
  const ent = useEntity(key);
  const text = useEntityText(ent.entity);
  const schema = useMemo(() => parseSchema(ent.entity?.definition.schema), [ent.entity]);
  const masters = useSchemaMasters(schema);
  const existing = useLocalQuery(async () => (id ? actions.fieldRecordWithSync('entity_record', id) : null), [id]);
  const parsed = existing.data?.row ? entityRecordSchema.safeParse(existing.data.row.record) : null;
  const record = parsed?.success ? parsed.data : null;
  const ready = !!ent.entity && !!schema && (!id || !existing.loading);
  const session = useFormSession({ draftKey: draftKey('record', key, id ?? 'new'), initial: record?.data ?? {}, purpose: 'FORM_FILE', parentType: 'entity_record', enabled: ready && (!id || !!record), ...(id ? { version: existing.data?.row?.version ?? null } : {}) });
  const [showErrors, setShowErrors] = useState(false);
  const first = useFirstError();
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Simulator round 3: a record the server refused for its fields opens with those fields marked and named.
  const refusedSync = existing.data?.sync;
  const refused = refusedSync?.status === 'FAILED' && refusedSync.lastErrorCode === 'VALIDATION_FAILED' ? refusedSync : null;
  const refusedFields = refused ? refusedFieldLabels(new ApiError('VALIDATION_FAILED', '', false, refused.lastErrorDetails ?? undefined), (k) => fieldLabelOf(schema, k, i18n.language)) : [];
  const refusedNote = refusedFields.length ? t('field.refusedFields', { count: refusedFields.length, fields: refusedFields.join(', ') }) : null;

  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/(app)/records/[entity]', params: { entity: key } }));
  const title = id ? t('records.editTitle', { name: text.name }) : t('records.new', { name: text.name });
  const header = <ScreenHeader title={title} onBack={back} backTestID="record-edit-back" />;

  if (ent.loading && !ent.data) return <Screen testID="record-edit-screen" header={header}><Loading variant="list" /></Screen>;
  if (!ent.entity || !schema) return <Screen testID="record-edit-screen" header={header}><ErrorView message={t('records.offlineNoCopy')} onRetry={() => void ent.reload()} /></Screen>;
  const allowedHere = id ? ent.entity.can.update : ent.entity.can.create;
  if (!allowedHere) return <Screen testID="record-edit-screen" header={header}><ErrorView message={t('records.notAllowed')} /></Screen>;
  if (!online && !ent.entity.definition.mobileOffline) return <Screen testID="record-edit-screen" header={header}><ErrorView message={t('records.needsNetwork')} /></Screen>;
  if (id && !existing.loading && !record) return <Screen testID="record-edit-screen" header={header}><ErrorView message={t('records.notOnPhone')} /></Screen>;
  if (!session.ready) return <Screen testID="record-edit-screen" header={header}><Loading variant="list" /></Screen>;
  if (record?.pendingApprovalRequestId) return <Screen testID="record-edit-screen" header={header}><ErrorView message={t('records.pendingNote')} /></Screen>;

  // Phase 11: the answers the server holds, as the edit started from them (a stored odd date is no new answer); none for
  // a record the server never took (its refused CREATE goes again with every answer checked)
  const onServer = existing.data?.row?.version != null;
  const stored = (onServer ? (session.base()?.values ?? record?.data ?? {}) : {}) as FormValues;
  const save = async () => {
    const errors = formErrors(schema, session.values, today, masters, undefined, stored);
    if (errors.length) {
      setShowErrors(true);
      first.show();
      setErr(t('records.fixErrors', { count: errors.length }));
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      session.settle();
      if (id) {
        await actions.updateEntityRecord(id, session.values, session.files, session.base());
        back();
      } else {
        const newId = await actions.createEntityRecord(key, session.values, session.files);
        router.replace({ pathname: '/(app)/records/[entity]/[id]', params: { entity: key, id: newId } });
      }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const discard = async () => {
    await session.discard();
    back();
  };

  return (
    <Screen
      testID="record-edit-screen"
      firstError={first}
      header={header}
      footer={
        <View style={{ gap: spacing.sm }}>
          <InlineError testID="record-edit-error" message={err} />
          <Button testID="record-save" icon="check" title={online ? t('records.save') : t('records.saveOffline')} loading={saving} onPress={() => void save()} />
        </View>
      }
    >
      <View style={{ gap: spacing.md }}>
        {session.restored ? (
          <View style={{ gap: spacing.xs }}>
            <InfoNotice testID="record-draft-restored" title={t('forms.draft.restored')} />
            {session.staleBase ? <InfoNotice testID="record-draft-stale" title={t('forms.draft.stale')} body={t('forms.draft.staleBody')} /> : null}
            <Button testID="record-draft-discard" variant="ghost" title={t('forms.draft.discard')} onPress={() => void discard()} />
          </View>
        ) : null}
        {refusedNote && !err ? <InlineError testID="record-edit-refused" message={refusedNote} /> : null}
        {!online ? <Body muted testID="record-edit-offline">{t('records.savedOnPhone')}</Body> : null}
        <FormFilesProvider value={session.fileCtx}>
          <FormRenderer schema={schema} values={session.values} onChange={session.set} masters={masters} showErrors={showErrors || !!refused} today={today} testIDPrefix="record-form" record={{ entityKey: key, recordId: record?.id ?? null, state: record?.stateKey ?? initialRecordState(ent.entity.workflow) }} autoNumberField={ent.entity.definition.autoNumber?.field} previous={stored} />
        </FormFilesProvider>
      </View>
    </Screen>
  );
}
