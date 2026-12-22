import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions } from '../../core/app';
import type { ActivityRow } from '../../core/fieldwork/views';
import { formatDateTime } from '../../i18n';
import { Body, Card, Empty, ErrorView, IconChip, Loading, Row, Screen, ScreenHeader, SyncBadge } from '../../ui/components';
import { useLocalQuery } from '../../ui/hooks';
import type { IconName } from '../../ui/icons';
import { goHome } from '../../ui/moduleGate';
import { spacing } from '../../ui/theme';

const ENTITY_ICON: Record<string, IconName> = {
  attendance: 'attendance', visit: 'visit', customer: 'customers', task: 'task', expense_claim: 'receipt', leave_request: 'leave',
  attendance_correction: 'edit', profile: 'person',
};

/**
 * Activity history (PHASE10 §1.2 #33, MB-23): my own actions made on this phone in the last 30 days, newest first,
 * with where each one stands (synced, waiting, failed, conflict). Read-only; the Sync centre acts on open items.
 */
export default function ActivityRoute() {
  const { t, i18n } = useTranslation();
  const { data, loading, error, reload } = useLocalQuery(() => actions.activity(), []);
  const title = (r: ActivityRow) => {
    const what = r.action ? t(`activity.action.${r.action}`, { defaultValue: r.action }) : t(`activity.op.${r.op}`, { defaultValue: r.op });
    return t('activity.row', { entity: t(`activity.entity.${r.entity}`, { defaultValue: r.entity }), what });
  };

  let body;
  if (loading && !data) body = <Loading variant="list" />;
  else if (error && !data) body = <ErrorView message={t('errors.UNKNOWN')} onRetry={reload} />;
  else if (!data?.length) body = <Empty icon="history" message={t('activity.empty')} />;
  else {
    body = (
      <FlatList
        testID="activity-list"
        data={data}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        renderItem={({ item }) => (
          <Card testID={`activity-${item.id}`}>
            <Row>
              <IconChip name={ENTITY_ICON[item.entity] ?? 'note'} size={40} tone={item.status === 'FAILED' || item.status === 'CONFLICT' ? 'danger' : 'primary'} />
              <View style={{ flex: 1, gap: spacing.xs }}>
                <Body>{title(item)}</Body>
                <Body muted>{formatDateTime(item.at, i18n.language)}</Body>
              </View>
            </Row>
            <SyncBadge status={item.status} />
          </Card>
        )}
      />
    );
  }

  return (
    <Screen
      testID="activity-screen"
      scroll={false}
      padded={false}
      header={<ScreenHeader title={t('activity.title')} subtitle={t('activity.subtitle')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="activity-back" />}
    >
      {body}
    </Screen>
  );
}
