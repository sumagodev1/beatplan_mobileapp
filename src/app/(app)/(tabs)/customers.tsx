import { useState } from 'react';
import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { repos } from '../../../core/app';
import { Body, Button, Card, Empty, ErrorView, Loading, OfflineBanner, Row, SyncBadge, TextField, Title } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';
import { spacing, useTheme } from '../../../ui/theme';

/** Customer search works fully offline against the local DB. */
export default function Customers() {
  const { t } = useTranslation();
  const theme = useTheme();
  const [q, setQ] = useState('');
  const { data, loading, error, reload } = useLocalQuery(() => repos.customers.list(q), [q]);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }} edges={['top']} testID="customers-screen">
      <OfflineBanner />
      <View style={{ padding: spacing.lg, gap: spacing.md }}>
        <Title>{t('customers.title')}</Title>
        <TextField testID="customer-search" label={t('common.search')} placeholder={t('customers.searchPlaceholder')} value={q} onChangeText={setQ} />
        <Button testID="add-customer" title={`+ ${t('customers.add')}`} onPress={() => router.push('/(app)/customer-new')} />
      </View>
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorView message={t('common.error')} onRetry={reload} />
      ) : (
        <FlatList
          data={data ?? []}
          keyExtractor={(c) => c.id}
          contentContainerStyle={{ paddingHorizontal: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
          ListEmptyComponent={<Empty message={t('customers.empty')} />}
          renderItem={({ item }) => (
            <Card>
              <Row>
                <Body style={{ fontWeight: '700', flex: 1 }}>{item.name}</Body>
                <SyncBadge status={item.syncStatus} />
              </Row>
              <Body muted>{[item.code, item.category, item.address].filter(Boolean).join(' · ')}</Body>
              {item.phone ? <Body muted>📞 {item.phone}</Body> : null}
            </Card>
          )}
        />
      )}
    </SafeAreaView>
  );
}
