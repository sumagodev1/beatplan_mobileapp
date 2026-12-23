import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../core/app';
import { canFillForms } from '../../../core/authz';
import type { PublishedFormView } from '../../../core/records/reads';
import { pickLabel } from '../../../ui/forms/formText';
import { Body, Button, Card, Empty, ErrorView, IconChip, Loading, Row, Screen, ScreenHeader } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';

/**
 * Forms (PHASE10 §1.2 #36): the standalone forms published to me (bootstrap `forms`, purpose `custom`). Each form's
 * schema is kept on the phone, refreshed when the bootstrap lists a newer version, so forms fill offline.
 */
export default function FormsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canFillForms(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('forms.title')}>
        <FormList />
      </AllowedGate>
    </ModuleGate>
  );
}

function FormList() {
  const { t, i18n } = useTranslation();
  const listed = useApp((s) => s.bootstrap?.forms ?? null);
  const keys = (listed ?? []).filter((f) => f.purpose === 'custom').map((f) => f.key);
  const q = useLocalQuery(async () => {
    const out: { key: string; form: PublishedFormView | null }[] = [];
    for (const key of keys) out.push({ key, form: await actions.formFor(key).catch(() => null) });
    return out;
  }, [keys.join('|')]);

  let body;
  if (q.loading && !q.data) body = <Loading variant="list" />;
  else if (q.error && !q.data) body = <ErrorView message={t('errors.UNKNOWN')} onRetry={q.reload} />;
  else if (!keys.length) body = <Empty icon="document" message={t('forms.none')} />;
  else {
    body = (
      <FlatList
        testID="forms-list"
        data={q.data ?? []}
        keyExtractor={(x) => x.key}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        renderItem={({ item }) => {
          const name = item.form ? pickLabel(item.form.labels, i18n.language) || item.key : item.key;
          return (
            <Card testID={`forms-item-${item.key}`} accessibilityLabel={name} onPress={item.form ? () => router.push({ pathname: '/(app)/forms/[key]', params: { key: item.key } }) : undefined}>
              <Row>
                <IconChip name="document" tone="primary" size={40} />
                <View style={{ flex: 1, gap: spacing.xs }}>
                  <Body>{name}</Body>
                  {item.form ? (item.form.description && pickLabel(item.form.description, i18n.language) ? <Body muted>{pickLabel(item.form.description, i18n.language)}</Body> : null) : <Body muted testID={`forms-item-${item.key}-unavailable`}>{t('forms.notDownloaded')}</Body>}
                </View>
              </Row>
            </Card>
          );
        }}
      />
    );
  }
  return (
    <Screen testID="forms-screen" scroll={false} padded={false} header={<ScreenHeader title={t('forms.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="forms-back" />}>
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}>
        <Button testID="forms-my-submissions" variant="secondary" icon="history" title={t('fieldScreens.forms.mine')} onPress={() => router.push('/(app)/form-submissions')} />
      </View>
      {body}
    </Screen>
  );
}
