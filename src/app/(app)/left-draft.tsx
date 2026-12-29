import { router, useLocalSearchParams } from 'expo-router';
import { Alert, Image, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../core/app';
import { resolveUri } from '../../core/fieldwork/fileUri';
import type { FollowUpDraft } from '../../core/fieldwork/followUp';
import { answersWithoutField, leftDraftKindKey, leftDraftOwnerKey } from '../../core/fieldwork/leftDrafts';
import { MASTER_LIST } from '../../core/masterLists';
import { isModuleEnabled } from '../../core/modules';
import { formatDate, formatDateTime } from '../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Screen, ScreenHeader } from '../../ui/components';
import { useMasters } from '../../ui/customers';
import { Fact } from '../../ui/fieldwork';
import { FormRenderer } from '../../ui/forms/FormRenderer';
import { parseSchema, useSchemaMasters } from '../../ui/forms/formSession';
import { pickLabel } from '../../ui/forms/formText';
import { FormFilesProvider } from '../../ui/forms/mediaFields';
import { useLocalQuery } from '../../ui/hooks';
import { goHome, InfoNotice } from '../../ui/moduleGate';
import { radius, spacing, useTheme } from '../../ui/theme';

const CHOICE_LISTS = [MASTER_LIST.visitOutcome, MASTER_LIST.missedReason] as const;

/**
 * P11-M71: a draft typed for a visit that is not on this phone any more, read only (from the Sync centre's hand-over
 * card). The form's published copy on the phone shows the answers as the form does; without it they are listed.
 * Discard asks first (it cannot be brought back). Offline too: everything here is on the phone.
 */
export default function LeftDraftRoute() {
  const { t, i18n } = useTranslation();
  const { key } = useLocalSearchParams<{ key: string }>();
  const today = useOrgToday();
  const visits = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'visits'));
  const q = useLocalQuery(async () => {
    const d = visits && key ? await actions.leftVisitDraft(String(key)) : null;
    const form = d?.kind === 'form' && d.formKey ? await actions.visitForm(d.formKey).catch(() => null) : null;
    return { d, form: form?.status === 'READY' ? form.form : null };
  }, [key, visits]);
  const schema = q.data?.form ? parseSchema(q.data.form.schema) : null;
  const masters = useSchemaMasters(schema);
  const choices = useMasters(CHOICE_LISTS);
  const theme = useTheme();
  const back = () => (router.canGoBack() ? router.back() : goHome());
  const d = q.data?.d ?? null;
  const discard = () =>
    Alert.alert(t('sync.leftDraft.discardTitle'), t('sync.leftDraft.discardBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('sync.leftDraft.discard'), style: 'destructive', onPress: () => void actions.discardLeftVisitDraft(String(key)).then(back, () => undefined) },
    ]);

  let body;
  if (!visits) body = <InfoNotice testID="left-draft-off" title={t('sync.leftDraft.title')} body={t('sync.leftDraft.notHere')} />;
  else if (q.loading && !q.data) body = <Loading />;
  else if (q.error && !q.data) body = <ErrorView message={t('errors.UNKNOWN')} onRetry={q.reload} />;
  else if (!d)
    body = (
      <View testID="left-draft-gone" style={{ flex: 1 }}>
        <Empty icon="note" message={t('sync.leftDraft.notHere')} />
      </View>
    );
  else {
    const what = [d.customerName ?? t('common.notAvailable'), d.plannedDate ? formatDate(d.plannedDate, i18n.language) : null].filter(Boolean).join(' · ');
    const answers = Object.values(d.values).filter((v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)).length;
    // Complete / Missed: what Complete or Missed showed — outcome or reason, notes, follow-up, photos and files
    const own = d.kind !== 'form';
    const v = d.values as { choice?: unknown; notes?: unknown; followUp?: Partial<FollowUpDraft> | null };
    const choice = own && typeof v.choice === 'string' && v.choice ? choices.labelOf(d.kind === 'missed' ? MASTER_LIST.missedReason : MASTER_LIST.visitOutcome, v.choice) : null;
    const notes = own && typeof v.notes === 'string' && v.notes.trim() ? v.notes.trim() : null;
    const fu = own && v.followUp && (v.followUp.kind === 'VISIT' || v.followUp.kind === 'TASK') ? v.followUp : null;
    const followUp = fu
      ? [t(fu.kind === 'VISIT' ? 'followUp.kindVisit' : 'followUp.kindTask'), typeof fu.date === 'string' && fu.date ? formatDate(fu.date, i18n.language) : null, typeof fu.note === 'string' && fu.note.trim() ? fu.note.trim() : null].filter(Boolean).join(' · ')
      : null;
    const gone = schema ? answersWithoutField(d.values, schema.fields.map((f) => f.key)) : 0;
    const files = d.files.length ? (
      <Card testID="left-draft-files">
        <Body style={{ fontWeight: '700' }}>{t('sync.leftDraft.photos')}</Body>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {d.files.map((f, i) =>
            typeof f.mime === 'string' && f.mime.startsWith('image/') && f.localUri ? (
              <Image key={f.id} testID={`left-draft-file-${i}`} source={{ uri: resolveUri(f.localUri) }} accessibilityIgnoresInvertColors style={{ width: 88, height: 88, borderRadius: radius.md, backgroundColor: theme.primaryBg }} />
            ) : null,
          )}
        </View>
        <Body muted>{t('sync.leftDraft.files', { count: d.files.length })}</Body>
      </Card>
    ) : null;
    body = (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}>
        <Card testID="left-draft-head">
          <Body style={{ fontWeight: '700' }}>{what}</Body>
          <Body muted testID="left-draft-owner">{t(leftDraftOwnerKey(d), { name: d.toUserName })}</Body>
          <Body>{t(leftDraftKindKey(d.kind))}</Body>
          {d.savedAt ? <Body muted>{t('sync.leftDraft.savedAt', { time: formatDateTime(new Date(d.savedAt).toISOString(), i18n.language) })}</Body> : null}
          <Body muted testID="left-draft-read-only">{t('sync.leftDraft.readOnly')}</Body>
        </Card>
        {schema && q.data?.form ? (
          <Card testID="left-draft-form">
            <Body style={{ fontWeight: '700' }}>{pickLabel(q.data.form.labels, i18n.language) || t('visitForm.title')}</Body>
            <FormFilesProvider value={{ files: d.files, add: () => undefined, purpose: 'FORM_FILE', parentType: 'visit' }}>
              <FormRenderer schema={schema} values={d.values} onChange={() => undefined} masters={masters} reviewMode today={today} testIDPrefix="left-draft-field" />
            </FormFilesProvider>
            {gone ? <Body muted testID="left-draft-gone-fields">{t('sync.leftDraft.gone', { count: gone })}</Body> : null}
          </Card>
        ) : own ? (
          <Card testID="left-draft-values">
            {choice ? <Fact testID="left-draft-choice" label={t(d.kind === 'missed' ? 'visit.missedReason' : 'visit.outcome')} value={choice} /> : null}
            {notes ? <Fact testID="left-draft-notes" label={t('visit.notes')} value={notes} /> : null}
            {followUp ? <Fact testID="left-draft-follow-up" label={t('followUp.title')} value={followUp} /> : null}
            {!choice && !notes && !followUp ? <Body muted testID="left-draft-answers">{t('sync.leftDraft.answers', { count: answers })}</Body> : null}
          </Card>
        ) : (
          <Card testID="left-draft-values">
            <Body muted testID="left-draft-no-form">{t('sync.leftDraft.noForm')}</Body>
            <Body muted testID="left-draft-answers">{t('sync.leftDraft.answers', { count: answers })}</Body>
          </Card>
        )}
        {own || !(schema && q.data?.form) ? files : null}
        <Button testID="left-draft-discard" variant="secondary" icon="close" title={t('sync.leftDraft.discard')} onPress={discard} />
      </ScrollView>
    );
  }
  return (
    <Screen testID="left-draft-screen" scroll={false} padded={false} header={<ScreenHeader title={t('sync.leftDraft.title')} onBack={back} backTestID="left-draft-back" />}>
      {body}
    </Screen>
  );
}
