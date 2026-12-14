import { router } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { actions, repos, todayStr, useApp } from '../../../core/app';
import { label, stateOf } from '../../../core/workflow/workflow';
import { Body, Card, Empty, ErrorView, Loading, OfflineBanner, Pill, Row, SyncBadge, Title } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';
import { spacing, useTheme } from '../../../ui/theme';

const TONE = { OPEN: 'info', IN_PROGRESS: 'warning', DONE: 'success', CANCELLED: 'danger' } as const;

export default function Beat() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const wf = useApp((s) => s.bootstrap?.workflows.visit);
  const syncing = useApp((s) => s.syncing);
  const { data, loading, error, reload } = useLocalQuery(() => repos.visits.listForDate(todayStr()));

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }} edges={['top']} testID="beat-screen">
      <OfflineBanner />
      <View style={{ padding: spacing.lg }}>
        <Title>{t('beat.title')}</Title>
      </View>
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorView message={t('common.error')} onRetry={reload} />
      ) : (
        <FlatList
          data={data ?? []}
          keyExtractor={(v) => v.id}
          contentContainerStyle={{ paddingHorizontal: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
          refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void actions.syncNow(true)} />}
          ListEmptyComponent={<Empty message={t('beat.empty')} />}
          renderItem={({ item, index }) => {
            const st = wf ? stateOf(wf, item.status) : undefined;
            return (
              <Card testID={`visit-card-${index}`} onPress={() => router.push(`/(app)/visit/${item.id}`)} accessibilityLabel={item.customerName ?? ''}>
                <Row>
                  <Pill label={t('beat.sequence', { n: item.sequence ?? index + 1 })} />
                  <Pill label={label(st?.labels, i18n.language, item.status)} tone={st ? TONE[st.category] : 'neutral'} />
                  <View style={{ flex: 1 }} />
                  <SyncBadge status={item.syncStatus} />
                </Row>
                <Body style={{ fontWeight: '700' }}>{item.customerName ?? '—'}</Body>
                {item.customerAddress ? <Body muted>{item.customerAddress}</Body> : null}
              </Card>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}
