import { router, useLocalSearchParams } from 'expo-router';
import { Alert, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../core/app';
import { isModuleEnabled } from '../../core/modules';
import { formatDate, formatDateTime } from '../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Screen, ScreenHeader } from '../../ui/components';
import { FormRenderer } from '../../ui/forms/FormRenderer';
import { parseSchema, useSchemaMasters } from '../../ui/forms/formSession';
import { pickLabel } from '../../ui/forms/formText';
import { FormFilesProvider } from '../../ui/forms/mediaFields';
import { useLocalQuery } from '../../ui/hooks';
import { goHome, InfoNotice } from '../../ui/moduleGate';
import { spacing } from '../../ui/theme';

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
    const notes = d.kind === 'complete' && typeof d.values.notes === 'string' && d.values.notes.trim() ? d.values.notes.trim() : null;
    body = (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}>
        <Card testID="left-draft-head">
          <Body style={{ fontWeight: '700' }}>{what}</Body>
          <Body muted>{d.toUserName ? t('sync.handoverList.mine', { name: d.toUserName }) : t('sync.handoverList.mineNoName')}</Body>
          <Body>{t(d.kind === 'form' ? 'sync.leftDraft.form' : 'sync.leftDraft.complete')}</Body>
          {d.savedAt ? <Body muted>{t('sync.leftDraft.savedAt', { time: formatDateTime(new Date(d.savedAt).toISOString(), i18n.language) })}</Body> : null}
          <Body muted testID="left-draft-read-only">{t('sync.leftDraft.readOnly')}</Body>
        </Card>
        {schema && q.data?.form ? (
          <Card testID="left-draft-form">
            <Body style={{ fontWeight: '700' }}>{pickLabel(q.data.form.labels, i18n.language) || t('visitForm.title')}</Body>
            <FormFilesProvider value={{ files: d.files, add: () => undefined, purpose: 'FORM_FILE', parentType: 'visit' }}>
              <FormRenderer schema={schema} values={d.values} onChange={() => undefined} masters={masters} reviewMode today={today} testIDPrefix="left-draft-field" />
            </FormFilesProvider>
          </Card>
        ) : (
          <Card testID="left-draft-values">
            {d.kind === 'form' ? <Body muted testID="left-draft-no-form">{t('sync.leftDraft.noForm')}</Body> : null}
            {notes ? <Body testID="left-draft-notes">{notes}</Body> : null}
            {d.kind === 'form' || !notes ? <Body muted testID="left-draft-answers">{t('sync.leftDraft.answers', { count: answers })}</Body> : null}
            {d.files.length ? <Body muted testID="left-draft-files">{t('sync.leftDraft.files', { count: d.files.length })}</Body> : null}
          </Card>
        )}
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
