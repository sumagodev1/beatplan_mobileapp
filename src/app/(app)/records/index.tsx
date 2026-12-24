import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp } from '../../../core/app';
import { canUseRecords } from '../../../core/authz';
import { label } from '../../../core/workflow/workflow';
import { Body, Card, Empty, ErrorView, IconChip, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { AsOfNotice } from '../../../ui/fieldwork';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { useEntities, useLocalRecords } from '../../../ui/records';
import { spacing } from '../../../ui/theme';

/**
 * Records hub (PHASE10 §1.2 #33): the custom entities published to me (`GET /entities`, last good copy offline) with
 * how many of my records the phone holds. Entities marked "works offline" can be created / edited without network.
 */
export default function RecordsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseRecords(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('records.title')}>
        <Hub />
      </AllowedGate>
    </ModuleGate>
  );
}

function Hub() {
  const { t, i18n } = useTranslation();
  const q = useEntities();
  const local = useLocalRecords(null);
  const count = (key: string) => (local.data ?? []).filter((r) => r.record.entityKey === key).length;
  const list = (q.data ?? []).filter((e) => e.can.view);

  let body;
  if (q.loading && !q.data) body = <Loading variant="list" />;
  else if (!q.data) body = <ErrorView message={q.error ? t('records.loadFailed') : t('records.offlineNoCopy')} onRetry={() => void q.reload()} />;
  else if (!list.length) body = <Empty icon="records" message={t('records.noEntities')} />;
  else {
    body = (
      <FlatList
        testID="records-entities"
        data={list}
        keyExtractor={(e) => e.key}
        ListHeaderComponent={<AsOfNotice fetchedAt={q.fetchedAt} error={q.error} testID="records-as-of" />}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        renderItem={({ item }) => {
          const name = label(item.pluralLabels, i18n.language, label(item.labels, i18n.language, item.key));
          return (
            <Card testID={`records-entity-${item.key}`} accessibilityLabel={name} onPress={() => router.push({ pathname: '/(app)/records/[entity]', params: { entity: item.key } })}>
              <Row>
                <IconChip name="records" tone="primary" size={40} />
                <View style={{ flex: 1, gap: spacing.xs }}>
                  <Body>{name}</Body>
                  <Body muted>{t('records.onPhone', { count: count(item.key) })}</Body>
                </View>
              </Row>
              {item.definition.mobileOffline ? <Pill testID={`records-entity-${item.key}-offline`} tone="success" icon="offline" label={t('records.worksOffline')} /> : <Pill tone="neutral" label={t('records.onlineOnly')} />}
            </Card>
          );
        }}
      />
    );
  }
  return (
    <Screen testID="records-screen" scroll={false} padded={false} header={<ScreenHeader title={t('records.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="records-back" />}>
      {body}
    </Screen>
  );
}
