import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, repos } from '../../core/app';
import { getLocation, type Coords } from '../../core/location';
import { label } from '../../core/workflow/workflow';
import { customerSchema, validate, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Choice, Screen, TextField } from '../../ui/components';
import { useErrorText, useFieldError, useLocalQuery } from '../../ui/hooks';

export default function NewCustomer() {
  const { t, i18n } = useTranslation();
  const { data: categories } = useLocalQuery(() => repos.masters.list('customer_category'));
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

  return (
    <Screen edges={[]} testID="customer-new-screen">
      <TextField testID="customer-name" label={t('customers.name')} value={form.name} onChangeText={setField('name')} maxLength={100} error={fieldError('name')} />
      <TextField testID="customer-phone" label={`${t('customers.phone')} (${t('common.optional')})`} keyboardType="phone-pad" value={form.phone} onChangeText={setField('phone')} maxLength={14} error={fieldError('phone')} />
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
        variant="secondary"
        title={loc ? `✓ ${t('customers.locationCaptured')}` : t('customers.captureLocation')}
        onPress={async () => setLoc(await getLocation(true))}
      />
      {err ? <Body>{err}</Body> : null}
      <Button testID="customer-save" title={t('common.save')} loading={busy} onPress={save} />
    </Screen>
  );
}
