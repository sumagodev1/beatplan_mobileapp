import { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../../core/app';
import { canUseRecords } from '../../../../core/authz';
import { entityRecordSchema, offlineTransitions, type EntityRecordView, type RecordWorkflow } from '../../../../core/records/reads';
import { label } from '../../../../core/workflow/workflow';
import { Body, Button, Card, ErrorView, Loading, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../../ui/components';
import { InlineError } from '../../../../ui/authComponents';
import { RecordSyncState, StatusPill } from '../../../../ui/fieldwork';
import { FormRenderer } from '../../../../ui/forms/FormRenderer';
import { fieldLabelOf, parseSchema, useSchemaMasters } from '../../../../ui/forms/formSession';
import { useErrorText, useLocalQuery } from '../../../../ui/hooks';
import { ModuleGate } from '../../../../ui/moduleGate';
import { AllowedGate } from '../../../../ui/permissionGate';
import { useEntity, useEntityText } from '../../../../ui/records';
import { spacing } from '../../../../ui/theme';

/**
 * Record detail (PHASE10 §1.2 #35): values (read-only renderer), workflow state, pending approval, what the phone still
 * holds for it, and the transitions I can take — online from the server (permission + guard), offline from the
 * published workflow (the server decides when it syncs; a refusal shows in the Sync centre). Edit when allowed and
 * not locked by a pending approval.
 */
export default function RecordDetailRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseRecords(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('records.title')}>
        <RecordDetail />
      </AllowedGate>
    </ModuleGate>
  );
}

function RecordDetail() {
  const { t, i18n } = useTranslation();
  const { entity: key = '', id = '' } = useLocalSearchParams<{ entity: string; id: string }>();
  const online = useApp((s) => s.online);
  const errorText = useErrorText();
  const ent = useEntity(key);
  const text = useEntityText(ent.entity);
  const schema = parseSchema(ent.entity?.definition.schema);
  const masters = useSchemaMasters(schema);
  const local = useLocalQuery(() => actions.fieldRecordWithSync('entity_record', id), [id]);
  const [remote, setRemote] = useState<EntityRecordView | null>(null);
  const [remoteErr, setRemoteErr] = useState<unknown>(null);
  const [wf, setWf] = useState<RecordWorkflow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const stored = local.data?.row ? entityRecordSchema.safeParse(local.data.row.record) : null;
  const record: EntityRecordView | null = stored?.success ? stored.data : remote;
  const onPhone = !!stored?.success;
  const localSynced = !local.data?.sync?.status;

  useEffect(() => {
    if (local.loading || onPhone || !online) return;
    actions.entityRecord(key, id).then(setRemote, setRemoteErr);
  }, [local.loading, onPhone, online, key, id]);
  useEffect(() => {
    // Only a record the server has (not one still waiting to be created) has a server workflow view.
    if (!online || !record || (onPhone && local.data?.sync?.localOnly)) return;
    actions.recordWorkflow(key, id).then(setWf, () => setWf(null));
  }, [online, record?.version, onPhone, local.data?.sync?.localOnly, key, id]); // eslint-disable-line react-hooks/exhaustive-deps -- refetch per version

  if (ent.loading && !ent.data) return <Shell><Loading variant="list" /></Shell>;
  if (!ent.entity) return <Shell><ErrorView message={t('records.offlineNoCopy')} onRetry={() => void ent.reload()} /></Shell>;
  if (local.loading && !local.data) return <Shell><Loading variant="list" /></Shell>;
  if (!record) {
    if (!online) return <Shell><ErrorView message={t('records.notOnPhone')} /></Shell>;
    if (remoteErr) return <Shell><ErrorView message={errorText(remoteErr)} onRetry={() => { setRemoteErr(null); void actions.entityRecord(key, id).then(setRemote, setRemoteErr); }} /></Shell>;
    return <Shell><Loading variant="list" /></Shell>;
  }

  const st = text.stateOf(record.stateKey);
  const pending = !!record.pendingApprovalRequestId || !!wf?.pendingApprovalRequestId;
  const queued = !!local.data?.sync?.status && !localSynced;
  // Online: the server's list for me. Offline (stored record): the published workflow from the current state.
  const transitions = pending
    ? []
    : wf
      ? wf.available.map((a) => ({ action: a.action, labels: a.labels, needsApproval: a.needsApproval, reasonRequired: a.reasonRequired }))
      : onPhone && !online
        ? offlineTransitions(ent.entity.workflow, record.stateKey).map((x) => ({ action: x.action, labels: x.labels, needsApproval: false, reasonRequired: false }))
        : [];
  const canEdit = ent.entity.can.update && onPhone && !pending && (online || ent.entity.definition.mobileOffline);

  const run = async (action: string, reasonRequired: boolean) => {
    if (reasonRequired && !comment.trim()) return setErr(t('records.reasonNeeded'));
    setBusy(action);
    setErr(null);
    try {
      await actions.transitionEntityRecord(id, action, comment.trim() || null);
      setComment('');
      await local.reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Shell title={text.title(record)} footer={canEdit ? <Button testID="record-edit" variant="secondary" icon="edit" title={t('records.edit')} onPress={() => router.push({ pathname: '/(app)/records/[entity]/edit', params: { entity: key, id } })} /> : null}>
      <View style={{ gap: spacing.md }}>
        <Card>
          <Row style={{ flexWrap: 'wrap' }}>
            {record.stateKey ? <StatusPill code={record.stateKey} labels={st?.labels} category={st?.category} testID="record-state" /> : null}
            {pending ? <StatusPill code="PENDING_APPROVAL" labels={{ [i18n.language]: t('records.pendingApproval') }} category="IN_PROGRESS" testID="record-pending" /> : null}
          </Row>
          {pending ? <Body muted testID="record-pending-note">{t('records.pendingNote')}</Body> : null}
          {!onPhone ? <Body muted testID="record-online-only">{t('records.onlineCopy')}</Body> : null}
          <RecordSyncState sync={local.data?.sync ?? null} testID="record-sync" fieldLabel={(k) => fieldLabelOf(schema, k, i18n.language)} actionLabel={(a) => (a === 'transition' ? t('records.actionTransition') : a)} />
        </Card>
        {schema ? <FormRenderer schema={schema} values={record.data} onChange={() => undefined} reviewMode masters={masters} testIDPrefix="record-field" autoNumberField={ent.entity.definition.autoNumber?.field} /> : <Body muted>{t('records.cannotShow')}</Body>}
        {transitions.length ? (
          <View style={{ gap: spacing.sm }} testID="record-transitions">
            <SectionLabel text={t('records.actions')} />
            {!online ? <Body muted>{t('records.offlineActions')}</Body> : null}
            <TextField testID="record-comment" label={t('records.comment')} value={comment} onChangeText={setComment} multiline />
            {transitions.map((x) => (
              <View key={x.action} style={{ gap: spacing.xs }}>
                <Button testID={`record-action-${x.action}`} title={label(x.labels, i18n.language, x.action)} loading={busy === x.action} disabled={!!busy || queued} onPress={() => void run(x.action, x.reasonRequired)} />
                {x.needsApproval ? <Body muted testID={`record-action-${x.action}-approval`}>{t('records.needsApproval')}</Body> : null}
              </View>
            ))}
            {queued ? <Body muted>{t('records.waitForSync')}</Body> : null}
          </View>
        ) : null}
        <InlineError testID="record-error" message={err} />
      </View>
    </Shell>
  );
}

function Shell({ children, title, footer }: { children: React.ReactNode; title?: string; footer?: React.ReactNode }) {
  const { t } = useTranslation();
  const { entity: key = '' } = useLocalSearchParams<{ entity: string }>();
  return (
    <Screen testID="record-screen" footer={footer} header={<ScreenHeader title={title ?? t('records.title')} onBack={() => (router.canGoBack() ? router.back() : router.replace({ pathname: '/(app)/records/[entity]', params: { entity: key } }))} backTestID="record-back" />}>
      {children}
    </Screen>
  );
}
