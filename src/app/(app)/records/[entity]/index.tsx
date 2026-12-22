import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../../core/app';
import { canUseRecords } from '../../../../core/authz';
import type { EntityRecordView } from '../../../../core/records/reads';
import { pickLabel } from '../../../../ui/forms/formText';
import { parseSchema } from '../../../../ui/forms/formSession';
import { Body, Button, Card, Empty, ErrorView, Loading, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../../ui/components';
import { RecordSyncState, StatusPill } from '../../../../ui/fieldwork';
import { useErrorText } from '../../../../ui/hooks';
import { ModuleGate } from '../../../../ui/moduleGate';
import { AllowedGate } from '../../../../ui/permissionGate';
import { columnText, useEntity, useEntityText, useLocalRecords, type LocalRecord } from '../../../../ui/records';
import { spacing } from '../../../../ui/theme';

/**
 * Records of one entity (PHASE10 §1.2 #34): mine on the phone (offline; queued changes and conflicts visible) and an
 * online search across everything I may see. "New" when the entity allows me to create.
 */
export default function EntityRecordsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseRecords(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('records.title')}>
        <EntityRecords />
      </AllowedGate>
    </ModuleGate>
  );
}

function EntityRecords() {
  const { t, i18n } = useTranslation();
  const { entity: key = '' } = useLocalSearchParams<{ entity: string }>();
  const online = useApp((s) => s.online);
  const errorText = useErrorText();
  const ent = useEntity(key);
  const text = useEntityText(ent.entity);
  const local = useLocalRecords(key);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<EntityRecordView[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const columns = ent.entity?.definition.listColumns ?? [];
  const schema = parseSchema(ent.entity?.definition.schema);
  const colLabel = (k: string) => {
    const f = schema?.fields?.find((x) => x.key === k);
    return f ? pickLabel(f.labels, i18n.language) || k : k;
  };

  const runSearch = async () => {
    setSearching(true);
    setSearchErr(null);
    try {
      setFound(await actions.searchEntityRecords(key, search.trim() || null));
    } catch (e) {
      setSearchErr(errorText(e));
    } finally {
      setSearching(false);
    }
  };

  const open = (id: string) => router.push({ pathname: '/(app)/records/[entity]/[id]', params: { entity: key, id } });
  const card = (r: EntityRecordView, sync: LocalRecord['sync'], prefix: string) => {
    const st = text.stateOf(r.stateKey);
    return (
      <Card key={`${prefix}-${r.id}`} testID={`${prefix}-${r.id}`} accessibilityLabel={text.title(r)} onPress={() => open(r.id)}>
        <Body>{text.title(r)}</Body>
        {columns.map((c) => {
          const v = columnText(r.data[c]);
          return v ? <Body key={c} muted>{`${colLabel(c)}: ${v}`}</Body> : null;
        })}
        <Row style={{ flexWrap: 'wrap' }}>
          {r.stateKey ? <StatusPill code={r.stateKey} labels={st?.labels} category={st?.category} testID={`${prefix}-${r.id}-state`} /> : null}
          {r.pendingApprovalRequestId ? <StatusPill code="PENDING_APPROVAL" labels={{ en: t('records.pendingApproval'), hi: t('records.pendingApproval'), mr: t('records.pendingApproval') }} category="IN_PROGRESS" /> : null}
        </Row>
        <RecordSyncState sync={sync} testID={`${prefix}-${r.id}-sync`} />
      </Card>
    );
  };

  let body;
  if (ent.loading && !ent.data) body = <Loading variant="list" />;
  else if (!ent.entity) body = <ErrorView message={ent.data ? t('records.notPublished') : t('records.offlineNoCopy')} onRetry={() => void ent.reload()} />;
  else {
    const mine = local.data ?? [];
    body = (
      <FlatList
        testID="entity-records-list"
        data={found ? [] : mine}
        keyExtractor={(x) => x.record.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm }}>
            {online ? (
              <Row>
                <View style={{ flex: 1 }}>
                  <TextField testID="entity-records-search" label={t('common.search')} value={search} onChangeText={setSearch} returnKeyType="search" onSubmitEditing={() => void runSearch()} />
                </View>
              </Row>
            ) : (
              <Body muted testID="entity-records-offline">{t('records.searchOffline')}</Body>
            )}
            {online ? <Button testID="entity-records-search-go" variant="secondary" icon="search" title={t('records.searchAll')} loading={searching} onPress={() => void runSearch()} /> : null}
            {searchErr ? <Body testID="entity-records-search-error">{searchErr}</Body> : null}
            {found ? (
              <View style={{ gap: spacing.md }}>
                <Row style={{ justifyContent: 'space-between' }}>
                  <SectionLabel text={t('records.results', { count: found.length })} />
                  <Button testID="entity-records-clear" variant="ghost" title={t('records.showMine')} onPress={() => setFound(null)} />
                </Row>
                {found.length ? found.map((r) => card(r, null, 'entity-result')) : <Body muted>{t('records.noResults')}</Body>}
              </View>
            ) : (
              <SectionLabel text={t('records.mine')} />
            )}
          </View>
        }
        ListEmptyComponent={found ? undefined : local.loading ? <Loading variant="list" count={2} /> : local.error ? <ErrorView message={t('errors.UNKNOWN')} onRetry={local.reload} /> : <Empty icon="records" message={t('records.emptyMine', { name: text.plural })} />}
        renderItem={({ item }) => card(item.record, item.sync, 'entity-record')}
      />
    );
  }
  const canCreate = !!ent.entity?.can.create && (online || !!ent.entity?.definition.mobileOffline);
  return (
    <Screen
      testID="entity-records-screen"
      scroll={false}
      padded={false}
      header={<ScreenHeader title={text.plural} onBack={() => (router.canGoBack() ? router.back() : router.replace('/(app)/records'))} backTestID="entity-records-back" />}
      footer={canCreate ? <Button testID="entity-records-new" icon="add" title={t('records.new', { name: text.name })} onPress={() => router.push({ pathname: '/(app)/records/[entity]/edit', params: { entity: key } })} /> : null}
    >
      {body}
    </Screen>
  );
}
