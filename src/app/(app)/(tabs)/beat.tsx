import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, todayStr, useApp } from '../../../core/app';
import { label, stateOf } from '../../../core/workflow/workflow';
import { formatDay } from '../../../i18n';
import { Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SearchBar, SyncBadge } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';
import { Icon } from '../../../ui/icons';
import { font, radius, spacing, useTheme } from '../../../ui/theme';
import { ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate } from '../../../ui/permissionGate';

const TONE = { OPEN: 'info', IN_PROGRESS: 'warning', DONE: 'success', CANCELLED: 'danger' } as const;
type Filter = 'all' | 'pending' | 'done';

/** Needs the `visits` module (PHASE3_CONTRACT §4). */
export default function BeatRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="visits">
      <PermissionGate capability="visits.view" title={t('tabs.beat')}>
        <Beat />
      </PermissionGate>
    </ModuleGate>
  );
}

function Beat() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const wf = useApp((s) => s.bootstrap?.workflows.visit);
  const syncing = useApp((s) => s.syncing);
  const { data, loading, error, reload } = useLocalQuery(() => repos.visits.listForDate(todayStr()));
  const [q, setQ] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');

  const all = useMemo(() => data ?? [], [data]);
  // "Done" = workflow states in the DONE/CANCELLED category (tenant workflow data, not hard-coded codes).
  const isDone = (status: string) => {
    const c = wf ? stateOf(wf, status)?.category : undefined;
    return c === 'DONE' || c === 'CANCELLED';
  };
  const doneCount = all.filter((v) => isDone(v.status)).length;
  const needle = q.trim().toLowerCase();
  const shown = all
    .map((v, index) => ({ v, index }))
    .filter(({ v }) => (filter === 'all' ? true : filter === 'done' ? isDone(v.status) : !isDone(v.status)))
    .filter(({ v }) => !needle || `${v.customerName ?? ''} ${v.customerAddress ?? ''}`.toLowerCase().includes(needle));

  const header = (
    <ScreenHeader
      menu
      title={t('beat.title')}
      subtitle={all.length ? `${formatDay(new Date(), i18n.language)} · ${t('home.visitsProgress', { done: doneCount, total: all.length })}` : formatDay(new Date(), i18n.language)}
    >
      <SearchBar
        testID="beat-search"
        label={t('common.search')}
        placeholder={t('beat.searchPlaceholder')}
        value={q}
        onChangeText={setQ}
        onFilter={() => setShowFilter((s) => !s)}
        filterActive={showFilter || filter !== 'all'}
        filterTestID="beat-filter"
        filterLabel={t('beat.filter')}
      />
    </ScreenHeader>
  );

  return (
    <Screen testID="beat-screen" header={header} scroll={false} padded={false}>
      {showFilter ? (
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}>
          <Choice
            label={t('beat.filter')}
            testIDPrefix="beat-filter"
            value={filter}
            onChange={(v) => setFilter(v as Filter)}
            options={[
              { value: 'all', label: t('beat.filterAll') },
              { value: 'pending', label: t('beat.filterPending') },
              { value: 'done', label: t('beat.filterDone') },
            ]}
          />
        </View>
      ) : null}
      {loading ? (
        <View style={{ padding: spacing.lg }}><Loading variant="list" /></View>
      ) : error ? (
        <ErrorView message={t('common.loadFailed')} onRetry={reload} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={({ v }) => v.id}
          contentContainerStyle={{ padding: spacing.lg, paddingTop: spacing.xl, gap: spacing.md, paddingBottom: spacing.xxl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void actions.syncNow(true)} tintColor={theme.primary} colors={[theme.primary]} />}
          ListEmptyComponent={<Empty icon="route" message={all.length ? t('beat.noMatch') : t('beat.empty')} />}
          renderItem={({ item: { v: item, index } }) => {
            const st = wf ? stateOf(wf, item.status) : undefined;
            const seqN = item.sequence ?? index + 1;
            const seq = t('beat.sequence', { n: seqN });
            const status = label(st?.labels, i18n.language, item.status);
            // Screen readers hear the whole card at once: stop, customer, workflow status and sync state.
            const a11y = [seq, item.customerName ?? '—', status, t(`status.${item.syncStatus}`)].join(', ');
            const done = isDone(item.status);
            return (
              <Card testID={`visit-card-${index}`} onPress={() => router.push(`/(app)/visit/${item.id}`)} accessibilityLabel={a11y}>
                <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
                  <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: done ? theme.successBg : theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
                    {done ? <Icon name="check" size={20} color={theme.success} /> : <Text style={{ color: theme.primaryText, fontWeight: '800', fontSize: font.md }}>{seqN}</Text>}
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text numberOfLines={2} style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{item.customerName ?? '—'}</Text>
                    {item.customerAddress ? (
                      <Row style={{ gap: 4 }}>
                        <Icon name="visit" size={13} color={theme.textMuted} />
                        <Text numberOfLines={1} style={{ flex: 1, color: theme.textMuted, fontSize: font.sm }}>{item.customerAddress}</Text>
                      </Row>
                    ) : null}
                  </View>
                  <Icon name="chevronRight" size={16} color={theme.textMuted} />
                </Row>
                <Row style={{ flexWrap: 'wrap', marginLeft: 56 }}>
                  <Pill label={seq} />
                  <Pill label={status} tone={st ? TONE[st.category] : 'neutral'} />
                  <SyncBadge status={item.syncStatus} />
                </Row>
              </Card>
            );
          }}
        />
      )}
    </Screen>
  );
}
