import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../core/app';
import { getLocation, type Coords } from '../../core/location';
import { label } from '../../core/workflow/workflow';
import { customerSchema, validate, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Card, Choice, ErrorView, Loading, Screen, ScreenHeader, TextField } from '../../ui/components';
import { InlineError } from '../../ui/authComponents';
import { useErrorText, useFieldError, useLocalQuery } from '../../ui/hooks';
import { ModuleGate } from '../../ui/moduleGate';
import { PermissionGate } from '../../ui/permissionGate';

/** Needs the `customers` module (PHASE3_CONTRACT §4). */
export default function NewCustomerRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="customers">
      <PermissionGate capability="customers.create" title={t('customers.newTitle')}>
        <NewCustomer />
      </PermissionGate>
    </ModuleGate>
  );
}

function NewCustomer() {
  const { t, i18n } = useTranslation();
  const { data: categories, loading, error: loadError, reload } = useLocalQuery(() => repos.masters.list('customer_category'));
  const online = useApp((s) => s.online);
  const syncing = useApp((s) => s.syncing);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', category: '', address: '' });
  const [loc, setLoc] = useState<Coords | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();
  const setField = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    const v = validate(customerSchema, { ...form, lat: loc?.lat ?? null, lng: loc?.lng ?? null });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setErr(null);
    setBusy(true);
    try {
      await actions.createCustomer(v.data);
      router.back();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function captureLocation() {
    setLocating(true);
    setLocErr(null);
    try {
      const c = await getLocation(true);
      if (c) setLoc(c);
      else setLocErr(t('customers.locationFailed'));
    } finally {
      setLocating(false);
    }
  }

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)/customers'));
  const header = <ScreenHeader title={t('customers.newTitle')} onBack={goBack} backTestID="customer-new-back" />;
  if (loading || loadError) {
    return (
      <Screen testID="customer-new-screen" header={header} scroll={false} padded={false}>
        {loading ? <Loading /> : <ErrorView message={t('common.loadFailed')} onRetry={reload} />}
      </Screen>
    );
  }
  const noCategories = (categories ?? []).length === 0;

  return (
    <Screen testID="customer-new-screen" header={header} footer={<Button testID="customer-save" title={t('common.save')} loading={busy} onPress={save} />}>
      <TextField testID="customer-name" label={t('customers.name')} value={form.name} onChangeText={setField('name')} maxLength={100} error={fieldError('name')} />
      <TextField testID="customer-phone" label={`${t('customers.phone')} (${t('common.optional')})`} keyboardType="phone-pad" value={form.phone} onChangeText={setField('phone')} maxLength={14} error={fieldError('phone')} />
      {noCategories ? (
        <Card testID="customer-no-categories">
          <Body>{t('customers.noCategories')}</Body>
          <Button
            testID="customer-categories-sync"
            icon="sync"
            variant="secondary"
            title={t('sync.syncNow')}
            loading={syncing}
            disabled={!online}
            onPress={() => void actions.syncNow(true)}
          />
        </Card>
      ) : null}
      <Choice
        testIDPrefix="category"
        label={t('customers.category')}
        options={(categories ?? []).map((c) => ({ value: c.code, label: label(c.labels, i18n.language, c.code) }))}
        value={form.category || null}
        onChange={setField('category')}
        error={fieldError('category')}
      />
      <TextField testID="customer-address" label={`${t('customers.address')} (${t('common.optional')})`} value={form.address} onChangeText={setField('address')} multiline maxLength={250} error={fieldError('address')} />
      <Button
        testID="customer-location"
        variant="secondary"
        icon={loc ? 'check' : 'location'}
        title={loc ? t('customers.locationCaptured') : t('customers.captureLocation')}
        loading={locating}
        onPress={captureLocation}
      />
      {locErr ? (
        <Body muted testID="customer-location-error">
          {locErr}
        </Body>
      ) : null}
      <InlineError testID="customer-save-error" message={err} />
    </Screen>
  );
}
