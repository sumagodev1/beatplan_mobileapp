import { useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, draftKey, useApp, useOrgToday } from '../../../core/app';
import { canFillForms } from '../../../core/authz';
import { InlineError } from '../../../ui/authComponents';
import { Body, Button, ErrorView, Loading, Screen, ScreenHeader } from '../../../ui/components';
import { FormRenderer } from '../../../ui/forms/FormRenderer';
import { formErrors, parseSchema, useFormSession, useSchemaMasters } from '../../../ui/forms/formSession';
import { pickLabel } from '../../../ui/forms/formText';
import { FormFilesProvider } from '../../../ui/forms/mediaFields';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { useFirstError } from '../../../ui/firstError';
import { spacing } from '../../../ui/theme';

/**
 * Fill a standalone form (PHASE10 §1.2 #36, §3.3): stored schema, draft autosave, files captured into the form,
 * submitted through the outbox (a submission is create-only; the server validates with the same engine).
 */
export default function FormFillRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canFillForms(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('forms.title')}>
        <FormFill />
      </AllowedGate>
    </ModuleGate>
  );
}

function FormFill() {
  const { t, i18n } = useTranslation();
  const { key = '' } = useLocalSearchParams<{ key: string }>();
  const online = useApp((s) => s.online);
  const today = useOrgToday();
  const errorText = useErrorText();
  const q = useLocalQuery(() => actions.formFor(key), [key]);
  const schema = useMemo(() => (q.data ? parseSchema(q.data.schema) : null), [q.data]);
  const masters = useSchemaMasters(schema);
  const session = useFormSession({ draftKey: draftKey('form', key, 'new'), initial: {}, purpose: 'FORM_FILE', parentType: 'form_submission', enabled: !!schema });
  const [showErrors, setShowErrors] = useState(false);
  const first = useFirstError();
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const back = () => (router.canGoBack() ? router.back() : router.replace('/(app)/forms'));
  const title = q.data ? pickLabel(q.data.labels, i18n.language) || key : t('forms.title');
  const header = <ScreenHeader title={title} onBack={back} backTestID="form-fill-back" />;

  if (q.loading && !q.data) return <Screen testID="form-fill-screen" header={header}><Loading variant="list" /></Screen>;
  if (!q.data || !schema) return <Screen testID="form-fill-screen" header={header}><ErrorView message={online ? t('forms.notDownloaded') : t('forms.offlineNoCopy')} onRetry={q.reload} /></Screen>;
  if (sent) {
    return (
      <Screen testID="form-fill-screen" header={header} footer={<Button testID="form-fill-done" title={t('common.done')} onPress={back} />}>
        <InfoNotice testID="form-fill-sent" title={online ? t('forms.sent') : t('forms.sentOffline')} />
      </Screen>
    );
  }
  if (!session.ready) return <Screen testID="form-fill-screen" header={header}><Loading variant="list" /></Screen>;

  const submit = async () => {
    const errors = formErrors(schema, session.values, today, masters);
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
      await actions.submitForm(key, q.data!.version, session.values, {}, session.files);
      setSent(true);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen
      testID="form-fill-screen"
      firstError={first}
      header={header}
      footer={
        <View style={{ gap: spacing.sm }}>
          <InlineError testID="form-fill-error" message={err} />
          <Button testID="form-fill-submit" icon="check" title={t('forms.submit')} loading={saving} onPress={() => void submit()} />
        </View>
      }
    >
      <View style={{ gap: spacing.md }}>
        {q.data.description && pickLabel(q.data.description, i18n.language) ? <Body muted>{pickLabel(q.data.description, i18n.language)}</Body> : null}
        {session.restored ? (
          <View style={{ gap: spacing.xs }}>
            <InfoNotice testID="form-draft-restored" title={t('forms.draft.restored')} />
            <Button testID="form-draft-discard" variant="ghost" title={t('forms.draft.discard')} onPress={() => void session.discard().then(back)} />
          </View>
        ) : null}
        <FormFilesProvider value={session.fileCtx}>
          <FormRenderer schema={schema} values={session.values} onChange={session.set} masters={masters} showErrors={showErrors} today={today} testIDPrefix="form-fill" />
        </FormFilesProvider>
      </View>
    </Screen>
  );
}
