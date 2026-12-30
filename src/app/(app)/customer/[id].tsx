import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Linking, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday } from '../../../core/app';
import { canCreateUnplannedVisit } from '../../../core/authz';
import { CUSTOMER_STATUS_LIST, isActiveCustomer } from '../../../core/customers/record';
import { codeWords, label, stateOf, unplannedEntryState } from '../../../core/workflow/workflow';
import { visitCategory, visitServerFacts, visitWorkflowOf } from '../../../core/workflow/visitWorkflow';
import { formatDateTime, formatDay } from '../../../i18n';
import { Body, Button, Card, Choice, CtaBar, Divider, Empty, ErrorView, HeaderButton, ListRow, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, SyncBadge } from '../../../ui/components';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { NavigateButton } from '../../../ui/navigateButton';
import { InlineError } from '../../../ui/authComponents';
import { ModuleGate, useModuleEnabled } from '../../../ui/moduleGate';
import { PermissionGate, useCan, useFieldAction } from '../../../ui/permissionGate';
import { FormRenderer } from '../../../ui/forms/FormRenderer';
import { CustomerActivity, CustomerPhotos } from '../../../ui/customerExtras';
import { CUSTOMER_LISTS, useCustomerCustomFields, useMasters, VerificationBadge } from '../../../ui/customers';
import { font, spacing, useTheme } from '../../../ui/theme';
import { MASTER_LIST } from '../../../core/masterLists';
import { Sheet } from '../../../ui/forms/pickers';

const TONE = { OPEN: 'info', IN_PROGRESS: 'warning', DONE: 'success', CANCELLED: 'danger' } as const;
const RECENT = 5;
const LISTS = [...CUSTOMER_LISTS, MASTER_LIST.visitOutcome, MASTER_LIST.visitPurpose, CUSTOMER_STATUS_LIST];

/**
 * MB-15 Customer details (PHASE7 §8): profile with the Phase 7 fields, contacts, verification badge, the beats it is
 * on, and Customer 360 lite — upcoming and recent visits stored on this phone, all offline. PHASE10 §11.9.2 adds the
 * photos (online) and, with `customer.record.view`, the activity list from the server (last copy offline).
 */
export default function CustomerDetailRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="customers">
      <PermissionGate capability="customers.view" title={t('customers.detailTitle')}>
        <CustomerDetail />
      </PermissionGate>
    </ModuleGate>
  );
}

function CustomerDetail() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const boot = useApp((s) => s.bootstrap);
  const wf = boot?.workflows.visit; // new visits: always the newest version
  // H3: upcoming / recent split by the organization's day, not the device date.
  const today = useOrgToday();
  const canEdit = useCan('customers.edit');
  const fieldAction = useFieldAction();
  const masters = useMasters(LISTS);
  // PHASE7 §11.7.4: "Unplanned visit" only with visit.unplanned.create, the visits module, and a workflow that has an
  // unplanned entry state (tenant data); the server checks it again.
  const canExecuteVisit = useCan('visit.execute');
  const canUnplanned = useApp((s) => canCreateUnplannedVisit(s.bootstrap)) && canExecuteVisit;
  const visitsOn = useModuleEnabled('visits');
  const errorText = useErrorText();
  const [unplannedBusy, setUnplannedBusy] = useState(false);
  const [unplannedErr, setUnplannedErr] = useState<string | null>(null);
  // PHASE9 §6.3: optional purpose of an unplanned visit (master `visit_purpose`, tenant data; no list → no question).
  const [purposeOpen, setPurposeOpen] = useState(false);
  const [purpose, setPurpose] = useState<string | null>(null);
  const custom = useCustomerCustomFields();
  const q = useLocalQuery(async () => {
    const customer = await repos.customers.get(String(id));
    if (!customer) return null;
    const [visits, beats] = await Promise.all([repos.visits.forCustomer(customer.id), repos.beats.forCustomer(customer.id).catch(() => [])]);
    // P11-M103: each visit is read in its own workflow version
    const facts = new Map(await Promise.all(visits.map(async (v) => [v.id, visitServerFacts(await repos.visits.extras(v.id))] as const)));
    return { customer, visits, facts, beats };
  }, [id]);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)/customers'));
  const c = q.data?.customer;
  const edit = () => fieldAction(() => router.push({ pathname: '/(app)/customer-new', params: { id: String(id) } }));
  const header = (
    <ScreenHeader
      title={c?.name ?? t('customers.detailTitle')}
      subtitle={c ? [c.code, c.territoryName].filter(Boolean).join(' · ') || null : null}
      onBack={goBack}
      backTestID="customer-detail-back"
      right={c && canEdit ? <HeaderButton testID="customer-edit" icon="note" label={t('common.edit')} onPress={edit} /> : null}
    />
  );
  if (q.loading) {
    return (
      <Screen testID="customer-detail-screen" header={header} scroll={false} padded={false}>
        <View style={{ padding: spacing.lg }}><Loading variant="list" count={3} /></View>
      </Screen>
    );
  }
  if (q.error || !c) {
    return (
      <Screen testID="customer-detail-screen" header={header} scroll={false} padded={false}>
        {q.error ? <ErrorView message={t('common.loadFailed')} onRetry={q.reload} /> : <ErrorView message={t('customers.notOnPhone')} action={{ title: t('common.back'), onPress: goBack }} />}
      </Screen>
    );
  }

  const unplannedEntry = wf ? unplannedEntryState(wf) : null;
  const purposeOptions = masters.options(MASTER_LIST.visitPurpose);
  // Simulator part 2: until the purposes are read from the phone the button waits — a tap must never skip the question.
  const purposesReady = !!masters.data || !!masters.error;
  const askPurpose = () => {
    if (!purposesReady) return;
    if (purposeOptions.length) setPurposeOpen(true);
    else startUnplanned(null);
  };
  const startUnplanned = (purposeCode: string | null) =>
    fieldAction(async () => {
      setPurposeOpen(false);
      setUnplannedBusy(true);
      setUnplannedErr(null);
      try {
        const visitId = await actions.createUnplannedVisit(c.id, purposeCode);
        router.push(`/(app)/visit/${visitId}`);
      } catch (e) {
        setUnplannedErr(errorText(e));
      } finally {
        setUnplannedBusy(false);
      }
    });
  const isDone = (v: { id: string; status: string; syncStatus?: string | null }) => {
    const cat = visitCategory(boot, { ...q.data?.facts.get(v.id), ...v });
    return cat === 'DONE' || cat === 'CANCELLED';
  };
  const visits = q.data?.visits ?? [];
  const upcoming = visits.filter((v) => v.plannedDate >= today && !isDone(v)).sort((a, b) => a.plannedDate.localeCompare(b.plannedDate));
  const recent = visits.filter((v) => !upcoming.includes(v)).slice(0, RECENT);
  const freq = masters.labelOf(MASTER_LIST.visitFrequency, c.visitFrequency);
  const freqText = c.visitEveryDays ? t('customers.everyNDays', { count: c.visitEveryDays }) : freq;
  const address = [c.address, c.addressLine2, c.city, c.district, c.state, c.pincode].filter(Boolean).join(', ');
  const hasCustom = custom.status === 'ready' && Object.values(c.customData).some((v) => v !== null && v !== undefined && v !== '');
  const visitRow = (v: (typeof visits)[number]) => {
    const own = visitWorkflowOf(boot, q.data?.facts.get(v.id));
    const st = own ? stateOf(own, v.status) : undefined;
    const category = visitCategory(boot, { ...q.data?.facts.get(v.id), ...v });
    const name = label(st?.labels, i18n.language, codeWords(v.status));
    return (
      <Card key={v.id} testID={`customer-visit-${v.id}`} onPress={() => router.push(`/(app)/visit/${v.id}`)} accessibilityLabel={`${formatDay(v.plannedDate, i18n.language)}, ${name}`}>
        <Row style={{ flexWrap: 'wrap' }}>
          <Text style={{ flex: 1, color: theme.text, fontWeight: '700', fontSize: font.md }}>{formatDay(v.plannedDate, i18n.language)}</Text>
          <Pill label={name} tone={category ? TONE[category] : 'neutral'} />
          <SyncBadge status={v.syncStatus} />
        </Row>
        {v.outcome ? <Body muted>{masters.labelOf(MASTER_LIST.visitOutcome, v.outcome) ?? v.outcome}</Body> : null}
      </Card>
    );
  };

  // UI review M18: the primary action stays in reach — sticky in the footer, not mid-scroll.
  // §11.8.7: any customer the phone holds is in the caller's scope (own, territory / team, or on one of the caller's
  // beats) — the server accepts the visit CREATE for all of them, so no "assigned to me" check here.
  const showUnplanned = !!unplannedEntry && canUnplanned && visitsOn && isActiveCustomer(c, masters.data?.[CUSTOMER_STATUS_LIST]);
  const footer = showUnplanned ? (
    <CtaBar testID="customer-unplanned-visit" icon="location" title={t('visit.startUnplanned')} subtitle={c.name} loading={unplannedBusy || !purposesReady} onPress={askPurpose} />
  ) : undefined;

  return (
    <Screen testID="customer-detail-screen" header={header} footer={footer}>
      <Row style={{ flexWrap: 'wrap' }}>
        <VerificationBadge customer={c} showVerified />
        {!isActiveCustomer(c, masters.data?.[CUSTOMER_STATUS_LIST]) ? <Pill testID="customer-inactive" tone="neutral" label={t('customers.inactive')} /> : null}
        {c.customerClass ? <Pill tone="primary" label={masters.labelOf(MASTER_LIST.customerClass, c.customerClass) ?? c.customerClass} /> : null}
        {c.category ? <Pill label={masters.labelOf(MASTER_LIST.customerCategory, c.category) ?? c.category} /> : null}
        {c.type ? <Pill label={masters.labelOf(MASTER_LIST.customerType, c.type) ?? c.type} /> : null}
        {c.priority ? <Pill tone="warning" icon="flag" label={masters.labelOf(MASTER_LIST.priority, c.priority) ?? c.priority} /> : null}
        <SyncBadge status={c.syncStatus} />
      </Row>

      <Card testID="customer-profile">
        {c.phone ? <ListRow testID="customer-call" icon="phone" title={c.phone} value={t('customers.call')} onPress={() => void Linking.openURL(`tel:${c.phone}`)} /> : null}
        {c.email ? <ListRow icon="note" title={t('customers.email')} value={c.email} /> : null}
        {c.taxId ? <ListRow icon="shield" title={t('customers.taxId')} value={c.taxId} /> : null}
        {address ? <ListRow icon="building" title={t('customers.address')} value={address} /> : null}
        {freqText ? <ListRow icon="calendar" title={t('customers.frequency')} value={freqText} /> : null}
        {c.territoryName ? <ListRow icon="route" title={t('customers.territory')} value={c.territoryName} /> : null}
        {c.lat !== null && c.lng !== null ? (
          <ListRow
            testID="customer-detail-location"
            icon="location"
            title={t('customers.location')}
            value={[`${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`, c.locationAccuracyM !== null ? t('customers.accuracy', { meters: c.locationAccuracyM }) : null, c.locationCapturedAt ? formatDateTime(c.locationCapturedAt, i18n.language) : null].filter(Boolean).join(' · ')}
          />
        ) : (
          <ListRow icon="location" title={t('customers.location')} value={t('customers.noLocation')} />
        )}
        <NavigateButton testID="customer-navigate" to={c} />
      </Card>

      <CustomerPhotos customerId={c.id} name={c.name} />

      <SectionLabel text={t('customers.section.contacts')} />
      {c.contacts.length ? (
        <Card testID="customer-contacts">
          {c.contacts.map((x, i) => (
            <View key={x.id ?? i}>
              {i ? <Divider /> : null}
              <ListRow
                icon="person"
                title={x.name}
                value={[x.designation, x.phone].filter(Boolean).join(' · ') || null}
                onPress={x.phone ? () => void Linking.openURL(`tel:${x.phone}`) : undefined}
                right={x.isPrimary ? <Pill tone="primary" label={t('customers.primary')} /> : undefined}
              />
            </View>
          ))}
        </Card>
      ) : (
        <Body muted testID="customer-no-contacts">{t('customers.noContacts')}</Body>
      )}

      {q.data?.beats.length ? (
        <>
          <SectionLabel text={t('customers.onBeats')} />
          <Card testID="customer-beats">
            {q.data.beats.map((b, i) => (
              <View key={b.id}>
                {i ? <Divider /> : null}
                <ListRow icon="route" title={b.name} value={t('beat.sequence', { n: b.customers.find((x) => x.customerId === c.id)?.sequence ?? '—' })} />
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {showUnplanned ? <InlineError testID="customer-unplanned-error" message={unplannedErr} /> : null}

      <SectionLabel text={t('customers.upcoming')} />
      {upcoming.length ? upcoming.map(visitRow) : <Body muted testID="customer-no-upcoming">{t('customers.noUpcoming')}</Body>}
      <SectionLabel text={t('customers.recent')} />
      {recent.length ? recent.map(visitRow) : <Empty icon="history" message={t('customers.noRecent')} />}
      <Body muted>{t('customers.visitsOnPhone')}</Body>

      <CustomerActivity customerId={c.id} />

      {hasCustom && custom.status === 'ready' ? (
        <>
          <SectionLabel text={t('customers.section.more')} />
          <FormRenderer schema={custom.schema} values={c.customData} masters={custom.masters} reviewMode testIDPrefix="customer-custom-view" />
        </>
      ) : null}
      <Sheet
        visible={purposeOpen}
        testID="unplanned-purpose-sheet"
        title={t('visit.purposeTitle')}
        onClose={() => setPurposeOpen(false)}
        footer={<Button testID="unplanned-purpose-start" icon="location" title={t('visit.startUnplanned')} onPress={() => startUnplanned(purpose)} />}
      >
        <Body muted>{t('visit.purposeHint')}</Body>
        <Choice label={t('visit.purpose')} testIDPrefix="unplanned-purpose" value={purpose} onChange={(v) => setPurpose(v === purpose ? null : v)} options={purposeOptions} />
      </Sheet>
    </Screen>
  );
}
