import { useState } from 'react';
import { router } from 'expo-router';
import { FlatList, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { repos } from '../../../core/app';
import { label } from '../../../core/workflow/workflow';
import { Button, Card, Choice, Empty, ErrorView, HeaderButton, IconChip, Loading, Pill, Row, Screen, ScreenHeader, SearchBar, SyncBadge } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';
import { Icon } from '../../../ui/icons';
import { font, spacing, useTheme } from '../../../ui/theme';
import { ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate, useCan, useFieldAction } from '../../../ui/permissionGate';
import { VerificationBadge } from '../../../ui/customers';
import { CUSTOMER_STATUS_LIST, isActiveCustomer, verificationTone } from '../../../core/customers/record';
import { MASTER_LIST } from '../../../core/masterLists';

const ALL = '__all__';

/**
 * MB-14 Customer search works fully offline against the local DB (name, code, area, phone). Category filter values
 * are tenant master data; "pending verification" follows the customer_verification workflow state (PHASE7 §8).
 */
/** Needs the `customers` module (PHASE3_CONTRACT §4). */
export default function CustomersRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="customers">
      <PermissionGate capability="customers.view" title={t('customers.title')}>
        <Customers />
      </PermissionGate>
    </ModuleGate>
  );
}

function Customers() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const [q, setQ] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const [category, setCategory] = useState<string>(ALL);
  const [verification, setVerification] = useState<'all' | 'pending'>('all');
  const { data, loading, error, reload } = useLocalQuery(() => repos.customers.list(q), [q]);
  const { data: categories } = useLocalQuery(() => repos.masters.list(MASTER_LIST.customerCategory));
  // PHASE7 §11.5: which status counts as active is the `customer_status` list's metadata.active (tenant data).
  const { data: statuses } = useLocalQuery(() => repos.masters.list(CUSTOMER_STATUS_LIST, { includeInactive: true }));
  const shown = (data ?? [])
    .filter((c) => category === ALL || c.category === category)
    .filter((c) => verification === 'all' || verificationTone(c) === 'pending');
  // PHASE4 §7/§11: "Add" needs the any-of gate `customers.create` (customer.field.create | customer.record.create); it
  // is a field action (location disclosure first).
  const canAdd = useCan('customers.create');
  const fieldAction = useFieldAction();
  const add = () => fieldAction(() => router.push('/(app)/customer-new'));
  const categoryLabel = (code: string | null) => {
    if (!code) return null;
    const m = (categories ?? []).find((c) => c.code === code);
    return m ? label(m.labels, i18n.language, code) : code;
  };

  const header = (
    <ScreenHeader
      menu
      title={t('customers.title')}
      subtitle={data ? t('customers.count', { count: shown.length }) : null}
      right={canAdd ? <HeaderButton testID="add-customer-header" icon="add" label={t('customers.add')} onPress={add} /> : null}
    >
      <SearchBar
        testID="customer-search"
        label={t('common.search')}
        placeholder={t('customers.searchPlaceholder')}
        value={q}
        onChangeText={setQ}
        onFilter={() => setShowFilter((s) => !s)}
        filterActive={showFilter || category !== ALL || verification !== 'all'}
        filterTestID="customer-filter"
        filterLabel={t('customers.filter')}
      />
    </ScreenHeader>
  );

  return (
    <Screen testID="customers-screen" header={header} scroll={false} padded={false}>
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg, gap: spacing.md }}>
        {showFilter && (categories ?? []).length ? (
          <Choice
            label={t('customers.filter')}
            testIDPrefix="customer-filter"
            value={category}
            onChange={setCategory}
            options={[{ value: ALL, label: t('customers.filterAll') }, ...(categories ?? []).map((c) => ({ value: c.code, label: label(c.labels, i18n.language, c.code) }))]}
          />
        ) : null}
        {showFilter ? (
          <Choice
            label={t('customers.filterVerification')}
            testIDPrefix="customer-verification-filter"
            value={verification}
            onChange={(v) => setVerification(v as 'all' | 'pending')}
            options={[{ value: 'all', label: t('customers.filterAll') }, { value: 'pending', label: t('customers.verification.pending') }]}
          />
        ) : null}
        {canAdd ? <Button testID="add-customer" icon="add" title={t('customers.add')} onPress={add} /> : null}
      </View>
      {loading ? (
        <View style={{ padding: spacing.lg }}><Loading variant="list" /></View>
      ) : error ? (
        <ErrorView message={t('common.error')} onRetry={reload} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(c) => c.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
          ListEmptyComponent={<Empty icon="customers" message={t('customers.empty')} />}
          renderItem={({ item }) => (
            <Card
              testID={`customer-card-${item.id}`}
              onPress={() => router.push({ pathname: '/(app)/customer/[id]', params: { id: item.id } })}
              accessibilityLabel={[item.name, categoryLabel(item.category), item.address, verificationTone(item) === 'pending' ? t('customers.verification.pending') : null, !isActiveCustomer(item, statuses) ? t('customers.inactive') : null, t(`status.${item.syncStatus}`)].filter(Boolean).join(', ')}
            >
              <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
                <IconChip name="customers" />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text numberOfLines={2} style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{item.name}</Text>
                  <Text numberOfLines={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{[item.code, categoryLabel(item.category), item.address].filter(Boolean).join(' · ')}</Text>
                  {item.phone ? (
                    <Row style={{ gap: 4 }}>
                      <Icon name="phone" size={13} color={theme.textMuted} />
                      <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{item.phone}</Text>
                    </Row>
                  ) : null}
                </View>
                <SyncBadge status={item.syncStatus} />
              </Row>
              {verificationTone(item) === 'pending' || verificationTone(item) === 'rejected' || !isActiveCustomer(item, statuses) ? (
                <Row style={{ flexWrap: 'wrap', marginLeft: 56 }}>
                  <VerificationBadge customer={item} />
                  {!isActiveCustomer(item, statuses) ? <Pill label={t('customers.inactive')} /> : null}
                </Row>
              ) : null}
            </Card>
          )}
        />
      )}
    </Screen>
  );
}
