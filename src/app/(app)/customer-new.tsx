import { useCallback, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../core/app';
import { getFix, type Fix } from '../../core/location';
import { orgDayOf, orgTimeZone } from '../../core/orgTime';
import { validate as validateForm } from '../../core/forms/engine';
import type { CustomerContact } from '../../core/db/models';
import { classDefaultFrequency, customerFormRules, frequencyAfterClassChange, withOnePrimary, type CustomerInput, type DuplicateOverride } from '../../core/customers/record';
import type { DuplicateCandidate } from '../../core/customers/duplicates';
import { contactSchema, customerSchema, everyDaysSchema, validate, type FieldErrors } from '../../validation/schemas';
import { formatDateTime } from '../../i18n';
import { Body, Button, Card, Choice, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../ui/components';
import { InlineError } from '../../ui/authComponents';
import { useErrorText, useFieldError, useLocalQuery } from '../../ui/hooks';
import { Icon } from '../../ui/icons';
import { ModuleGate } from '../../ui/moduleGate';
import { AllowedGate, useCan } from '../../ui/permissionGate';
import { FormRenderer } from '../../ui/forms/FormRenderer';
import { CUSTOMER_LISTS, DuplicateSheet, useCustomerCustomFields, useMasters, type DuplicateChoice } from '../../ui/customers';
import { useFirstError } from '../../ui/firstError';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../ui/theme';
import { MASTER_LIST } from '../../core/masterLists';
import type { NewFileRef } from '../../core/fieldwork/files';
import { EvidenceStrip } from '../../ui/fieldwork';

/**
 * MB-19 Add customer / edit customer (PHASE7 §8). `?id=` edits. Offline-first: saved on the phone and sent with the
 * outbox. GPS capture shows its accuracy and can be retried; the duplicate pre-check runs on the customers stored on
 * this phone (the server's DUPLICATE_SUSPECTED stays the authority, resolved in the Sync centre).
 * Photo capture needs a native camera module this build does not have (docs/GAPS.md, Phase 9 file service).
 * Needs the `customers` module (PHASE3_CONTRACT §4) and the create / edit permission.
 */
export default function CustomerFormRoute() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const canCreate = useCan('customers.create');
  const canEdit = useCan('customers.edit');
  const editing = typeof id === 'string' && id.length > 0;
  const title = editing ? t('customers.editTitle') : t('customers.newTitle');
  return (
    <ModuleGate module="customers">
      <AllowedGate allowed={editing ? canEdit : canCreate} title={title}>
        <CustomerForm id={editing ? id : null} title={title} />
      </AllowedGate>
    </ModuleGate>
  );
}

type Form = {
  name: string; phone: string; email: string; taxId: string; category: string; type: string; customerClass: string; priority: string;
  visitFrequency: string; visitEveryDays: string; address: string; city: string; pincode: string;
};
const EMPTY: Form = { name: '', phone: '', email: '', taxId: '', category: '', type: '', customerClass: '', priority: '', visitFrequency: '', visitEveryDays: '', address: '', city: '', pincode: '' };
/**
 * L2: `key` is a stable draft key (never the list index, so removing a contact never moves another one's errors);
 * `isPrimary` is kept from the stored record and changed only by "make main contact".
 */
type ContactDraft = { key: string; id: string | null; name: string; phone: string; designation: string; isPrimary: boolean };
let draftSeq = 0;
const draftKey = () => `draft-${++draftSeq}`;

function CustomerForm({ id, title }: { id: string | null; title: string }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const online = useApp((s) => s.online);
  const syncing = useApp((s) => s.syncing);
  const timeZone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  // L1: weak-fix threshold and contact cap from the policy `customer` section (fallback: this build's values).
  const rawCustomerPolicy = useApp((s) => s.bootstrap?.policy?.customer as Record<string, unknown> | undefined);
  const formRules = useMemo(() => customerFormRules(rawCustomerPolicy), [rawCustomerPolicy]);
  const masters = useMasters(CUSTOMER_LISTS);
  const existing = useLocalQuery(() => (id ? repos.customers.get(id) : Promise.resolve(null)), [id]);
  const custom = useCustomerCustomFields();
  const [form, setForm] = useState<Form>(EMPTY);
  const [contacts, setContacts] = useState<ContactDraft[]>([]);
  const [customData, setCustomData] = useState<Record<string, unknown>>({});
  const [fix, setFix] = useState<Fix | null>(null);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState<string | null>(null);
  // PHASE10 §1 #20: shop photos (CUSTOMER_PHOTO), compressed on the phone, uploaded after the customer is saved.
  const [photos, setPhotos] = useState<NewFileRef[]>([]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [contactErrors, setContactErrors] = useState<Record<string, FieldErrors>>({});
  const [showCustomErrors, setShowCustomErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dups, setDups] = useState<DuplicateCandidate[] | null>(null);
  const [pending, setPending] = useState<CustomerInput | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  /** §11.9.4: the user picked a frequency (or the stored customer has one) — a class change no longer prefills it. */
  const [frequencyChosen, setFrequencyChosen] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();
  const setField = (k: keyof Form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  // Edit: fill the form once from the stored customer (state adjusted while rendering, not in an effect).
  const c = existing.data;
  // Phase 11: the answers the server holds (a stored odd date is no new answer); none for a customer it never took
  const serverCustom = c && c.version != null ? (c.customData ?? {}) : {};
  if (c && loadedId !== c.id) {
    setLoadedId(c.id);
    setFrequencyChosen(!!c.visitFrequency);
    setForm({
      name: c.name, phone: c.phone ?? '', email: c.email ?? '', taxId: c.taxId ?? '', category: c.category ?? '', type: c.type ?? '',
      customerClass: c.customerClass ?? '', priority: c.priority ?? '', visitFrequency: c.visitFrequency ?? '',
      visitEveryDays: c.visitEveryDays ? String(c.visitEveryDays) : '', address: c.address ?? '', city: c.city ?? '', pincode: c.pincode ?? '',
    });
    setContacts(withOnePrimary(c.contacts.map((x) => ({ key: x.id ?? draftKey(), id: x.id, name: x.name, phone: x.phone ?? '', designation: x.designation ?? '', isPrimary: x.isPrimary === true }))));
    setCustomData(c.customData);
    if (c.lat !== null && c.lng !== null) setFix({ lat: c.lat, lng: c.lng, accuracyM: c.locationAccuracyM, capturedAt: c.locationCapturedAt ?? '' });
  }

  /** Class picked: prefill the visit frequency from the class default (cached masters, offline too) unless chosen. */
  function pickClass(code: string) {
    const def = classDefaultFrequency(masters.values(MASTER_LIST.customerClass), masters.values(MASTER_LIST.visitFrequency), code);
    setForm((f) => ({ ...f, customerClass: code, visitFrequency: frequencyAfterClassChange(f.visitFrequency, frequencyChosen, def) }));
  }
  function pickFrequency(code: string) {
    setFrequencyChosen(true);
    setField('visitFrequency')(code);
  }

  const customFrequency = useMemo(
    () => masters.values(MASTER_LIST.visitFrequency).find((v) => v.code === form.visitFrequency)?.metadata?.custom === true,
    [masters, form.visitFrequency],
  );

  // Android report 1 K10: Save with a missing field (category) scrolled far down seemed to do nothing — the message
  // was out of sight. The first part with an error is scrolled into view.
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const first = useFirstError();
  const partY = useRef<Partial<Record<FormPart, number>>>({});
  const onPartY = useCallback((part: FormPart, y: number) => {
    partY.current[part] = y;
  }, []);
  function showFirstError(part: FormPart | null) {
    const y = part ? partY.current[part] : undefined;
    first.show(() => (y === undefined ? undefined : scroller.current?.scrollTo({ y: Math.max(0, y - spacing.md), animated: true })));
  }

  /** Validated input, or null (errors shown). */
  function collect(): CustomerInput | null {
    const v = validate(customerSchema, { ...form, lat: fix?.lat ?? null, lng: fix?.lng ?? null });
    const errs: FieldErrors = v.ok ? {} : { ...v.errors };
    let everyDays: number | null = null;
    if (customFrequency) {
      const d = everyDaysSchema.safeParse(form.visitEveryDays);
      if (d.success) everyDays = d.data;
      else errs.visitEveryDays = { key: 'validation.everyDays' };
    }
    const cErrs: Record<string, FieldErrors> = {};
    const cleanContacts: CustomerContact[] = [];
    for (const x of withOnePrimary(contacts)) {
      const r = validate(contactSchema, x);
      if (!r.ok) cErrs[x.key] = r.errors;
      else cleanContacts.push({ id: x.id, name: r.data.name, phone: r.data.phone, designation: r.data.designation, email: null, isPrimary: x.isPrimary });
    }
    let customOk = true;
    if (custom.status === 'ready') {
      const problems = validateForm(custom.schema, customData, { today: orgDayOf(timeZone), masters: custom.masters, years: { previous: serverCustom } });
      customOk = problems.length === 0;
      setShowCustomErrors(!customOk);
    }
    setErrors(errs);
    setContactErrors(cErrs);
    if (!v.ok || Object.keys(errs).length || Object.keys(cErrs).length || !customOk) {
      showFirstError(firstPartWithError(errs, Object.keys(cErrs).length > 0, customOk));
      return null;
    }
    return {
      name: v.data.name, phone: v.data.phone, email: v.data.email, taxId: v.data.taxId, category: v.data.category,
      type: form.type || null, customerClass: form.customerClass || null, priority: form.priority || null,
      visitFrequency: form.visitFrequency || null, visitEveryDays: customFrequency ? everyDays : null,
      address: v.data.address, city: v.data.city, pincode: v.data.pincode,
      lat: fix?.lat ?? null, lng: fix?.lng ?? null, locationAccuracyM: fix?.accuracyM ?? null, locationCapturedAt: fix ? fix.capturedAt || null : null,
      contacts: cleanContacts, customData,
    };
  }

  async function persist(input: CustomerInput, override: DuplicateOverride | null) {
    setErr(null);
    setBusy(true);
    try {
      if (id) {
        await actions.updateCustomer(id, input, { duplicateOverride: override, ...(photos.length ? { photos } : {}) });
        goBack();
      } else {
        const newId = await actions.createCustomer(input, { duplicateOverride: override, ...(photos.length ? { photos } : {}) });
        router.replace({ pathname: '/(app)/customer/[id]', params: { id: newId } });
      }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const input = collect();
    if (!input) return;
    // Offline pre-check (create, or an edit that changes what identifies the customer).
    const identityChanged = !c || c.name !== input.name || c.phone !== input.phone || c.taxId !== input.taxId || c.lat !== input.lat || c.lng !== input.lng;
    if (identityChanged) {
      const found = await actions.findCustomerDuplicates({ id, name: input.name, phone: input.phone, taxId: input.taxId, lat: input.lat, lng: input.lng, locationAccuracyM: input.locationAccuracyM });
      if (found.length) {
        setPending(input);
        setDups(found);
        return;
      }
    }
    await persist(input, null);
  }

  function onDuplicateChoice(choice: DuplicateChoice) {
    const input = pending;
    setDups(null);
    setPending(null);
    if (choice.kind === 'USE_EXISTING') {
      // Nothing is saved: the existing customer opens instead.
      router.replace({ pathname: '/(app)/customer/[id]', params: { id: choice.existingId } });
      return;
    }
    if (input) void persist(input, { reason: choice.reason, candidateIds: choice.candidateIds });
  }

  async function captureLocation() {
    setLocating(true);
    setLocErr(null);
    try {
      const f = await getFix(true);
      if (f) setFix(f);
      else setLocErr(t('customers.locationFailed'));
    } finally {
      setLocating(false);
    }
  }

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)/customers'));
  const header = <ScreenHeader title={title} onBack={goBack} backTestID="customer-new-back" />;
  if (masters.loading || existing.loading || masters.error || existing.error) {
    return (
      <Screen testID="customer-new-screen" header={header} scroll={false} padded={false}>
        {masters.error || existing.error ? <ErrorView message={t('common.loadFailed')} onRetry={() => { masters.reload(); existing.reload(); }} /> : <Loading />}
      </Screen>
    );
  }
  if (id && !c) {
    return (
      <Screen testID="customer-new-screen" header={header} scroll={false} padded={false}>
        <ErrorView message={t('customers.notOnPhone')} action={{ title: t('common.back'), onPress: goBack }} />
      </Screen>
    );
  }
  const categories = masters.options(MASTER_LIST.customerCategory);
  const noCategories = categories.length === 0;
  const opt = (list: string) => masters.options(list);
  const weak = fix?.accuracyM != null && fix.accuracyM > formRules.weakAccuracyM;
  const contactError = (key: string, field: 'name' | 'phone') => {
    const e = contactErrors[key]?.[field];
    return e ? t(e.key, e.params) : null;
  };
  const editContact = (key: string, patch: Partial<ContactDraft>) => setContacts((l) => l.map((y) => (y.key === key ? { ...y, ...patch } : y)));

  return (
    <Screen testID="customer-new-screen" scrollRef={scroller} firstError={first} header={header} footer={<Button testID="customer-save" title={t('common.save')} loading={busy} onPress={save} />}>
      <SectionLabel text={t('customers.section.basic')} />
      <FormPartView part="basic" onY={onPartY}>
      <TextField testID="customer-name" label={t('customers.name')} value={form.name} onChangeText={setField('name')} maxLength={100} error={fieldError('name')} />
      <TextField testID="customer-phone" label={`${t('customers.phone')} (${t('common.optional')})`} keyboardType="phone-pad" value={form.phone} onChangeText={setField('phone')} maxLength={14} error={fieldError('phone')} />
      <TextField testID="customer-email" label={`${t('customers.email')} (${t('common.optional')})`} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} value={form.email} onChangeText={setField('email')} maxLength={120} error={fieldError('email')} />
      <TextField testID="customer-tax-id" label={`${t('customers.taxId')} (${t('common.optional')})`} autoCapitalize="characters" autoCorrect={false} value={form.taxId} onChangeText={setField('taxId')} maxLength={20} error={fieldError('taxId')} />
      </FormPartView>

      <SectionLabel text={t('customers.section.classification')} />
      <FormPartView part="category" onY={onPartY}>
      {noCategories ? (
        <Card testID="customer-no-categories">
          <Body>{t('customers.noCategories')}</Body>
          <Button testID="customer-categories-sync" icon="sync" variant="secondary" title={t('sync.syncNow')} loading={syncing} disabled={!online} onPress={() => void actions.syncNow(true)} />
        </Card>
      ) : null}
      <Choice testIDPrefix="category" label={t('customers.category')} options={categories} value={form.category || null} onChange={setField('category')} error={fieldError('category')} />
      </FormPartView>
      {opt(MASTER_LIST.customerType).length ? <Choice testIDPrefix="type" label={`${t('customers.type')} (${t('common.optional')})`} options={opt(MASTER_LIST.customerType)} value={form.type || null} onChange={setField('type')} /> : null}
      {opt(MASTER_LIST.customerClass).length ? <Choice testIDPrefix="class" label={`${t('customers.class')} (${t('common.optional')})`} options={opt(MASTER_LIST.customerClass)} value={form.customerClass || null} onChange={pickClass} /> : null}
      {opt(MASTER_LIST.priority).length ? <Choice testIDPrefix="priority" label={`${t('customers.priority')} (${t('common.optional')})`} options={opt(MASTER_LIST.priority)} value={form.priority || null} onChange={setField('priority')} /> : null}
      {opt(MASTER_LIST.visitFrequency).length ? <Choice testIDPrefix="frequency" label={`${t('customers.frequency')} (${t('common.optional')})`} options={opt(MASTER_LIST.visitFrequency)} value={form.visitFrequency || null} onChange={pickFrequency} /> : null}
      {customFrequency ? (
        <FormPartView part="everyDays" onY={onPartY}>
        <TextField testID="customer-every-days" label={t('customers.everyDays')} keyboardType="number-pad" value={form.visitEveryDays} onChangeText={setField('visitEveryDays')} maxLength={3} error={fieldError('visitEveryDays')} />
        </FormPartView>
      ) : null}

      <SectionLabel text={t('customers.section.address')} />
      <FormPartView part="address" onY={onPartY}>
      <TextField testID="customer-address" label={`${t('customers.address')} (${t('common.optional')})`} value={form.address} onChangeText={setField('address')} multiline maxLength={250} error={fieldError('address')} />
      <Row style={{ alignItems: 'flex-start' }}>
        <View style={{ flex: 1 }}>
          <TextField testID="customer-city" label={`${t('customers.city')} (${t('common.optional')})`} value={form.city} onChangeText={setField('city')} maxLength={60} error={fieldError('city')} />
        </View>
        <View style={{ flex: 1 }}>
          <TextField testID="customer-pincode" label={`${t('customers.pincode')} (${t('common.optional')})`} keyboardType="number-pad" value={form.pincode} onChangeText={setField('pincode')} maxLength={10} error={fieldError('pincode')} />
        </View>
      </Row>
      </FormPartView>

      <SectionLabel text={t('customers.section.location')} />
      <Card testID="customer-location-card">
        {fix ? (
          <>
            <Row style={{ flexWrap: 'wrap' }}>
              <Pill testID="customer-location-captured" tone="success" icon="check" label={t('customers.locationCaptured')} />
              {fix.accuracyM !== null ? <Pill testID="customer-location-accuracy" tone={weak ? 'warning' : 'info'} icon="location" label={t('customers.accuracy', { meters: fix.accuracyM })} /> : null}
            </Row>
            <Body muted testID="customer-location-coords">{`${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)}`}{fix.capturedAt ? ` · ${formatDateTime(fix.capturedAt, i18n.language)}` : ''}</Body>
            {weak ? <Body testID="customer-location-weak">{t('customers.accuracyWeak')}</Body> : null}
          </>
        ) : (
          <Body muted>{t('customers.locationHelp')}</Body>
        )}
        <Button
          testID="customer-location"
          variant="secondary"
          icon={fix ? 'refresh' : 'location'}
          title={locating ? t('customers.locating') : fix ? t('customers.recapture') : t('customers.captureLocation')}
          loading={locating}
          onPress={captureLocation}
        />
        {!online ? <Body muted testID="customer-location-offline">{t('customers.locationOffline')}</Body> : null}
        {locErr ? <Body testID="customer-location-error">{locErr}</Body> : null}
      </Card>

      <Card testID="customer-photos-card">
        <EvidenceStrip
          testID="customer-photos"
          label={t('customers.photos')}
          files={photos}
          onChange={setPhotos}
          request={{ purpose: 'CUSTOMER_PHOTO', parentType: 'customer', ...(fix ? { position: { lat: fix.lat, lng: fix.lng } } : {}) }}
          sources={['camera', 'library']}
          max={5}
        />
        <Body muted>{t('customers.photosHelp')}</Body>
      </Card>

      <SectionLabel text={t('customers.section.contacts')} />
      <FormPartView part="contacts" onY={onPartY}>
      {contacts.map((x, i) => (
        <Card key={x.key} testID={`contact-${i}`}>
          <Row>
            <Text style={{ flex: 1, color: theme.text, fontWeight: '700', fontSize: font.md }}>{x.isPrimary ? t('customers.contactPrimary') : t('customers.contactN', { n: i + 1 })}</Text>
            <Pressable
              testID={`contact-remove-${i}`}
              accessibilityRole="button"
              accessibilityLabel={t('customers.contactRemove')}
              onPress={() => setContacts((l) => withOnePrimary(l.filter((y) => y.key !== x.key)))}
              style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md }}
            >
              <Icon name="close" size={18} color={theme.textMuted} />
            </Pressable>
          </Row>
          <TextField testID={`contact-name-${i}`} label={t('customers.contactName')} value={x.name} maxLength={100} onChangeText={(v) => editContact(x.key, { name: v })} error={contactError(x.key, 'name')} />
          <TextField testID={`contact-phone-${i}`} label={`${t('customers.phone')} (${t('common.optional')})`} keyboardType="phone-pad" value={x.phone} maxLength={14} onChangeText={(v) => editContact(x.key, { phone: v })} error={contactError(x.key, 'phone')} />
          <TextField testID={`contact-designation-${i}`} label={`${t('customers.contactRole')} (${t('common.optional')})`} value={x.designation} maxLength={60} onChangeText={(v) => editContact(x.key, { designation: v })} />
          {!x.isPrimary ? (
            <Button
              testID={`contact-make-primary-${i}`}
              variant="ghost"
              icon="check"
              title={t('customers.contactMakePrimary')}
              onPress={() => setContacts((l) => l.map((y) => ({ ...y, isPrimary: y.key === x.key })))}
            />
          ) : null}
        </Card>
      ))}
      </FormPartView>
      {contacts.length < formRules.maxContacts ? (
        <Button
          testID="contact-add"
          variant="secondary"
          icon="add"
          title={t('customers.contactAdd')}
          onPress={() => setContacts((l) => withOnePrimary([...l, { key: draftKey(), id: null, name: '', phone: '', designation: '', isPrimary: false }]))}
        />
      ) : null}

      {custom.status === 'ready' ? (
        <>
          <SectionLabel text={t('customers.section.more')} />
          <FormPartView part="custom" onY={onPartY}>
          <FormRenderer schema={custom.schema} values={customData} masters={custom.masters} showErrors={showCustomErrors} testIDPrefix="customer-custom" previous={serverCustom} onChange={(k, v) => setCustomData((d) => ({ ...d, [k]: v }))} />
          </FormPartView>
        </>
      ) : custom.status === 'loading' ? (
        <Loading variant="list" count={1} />
      ) : custom.status === 'unavailable' ? (
        <Body muted testID="customer-custom-unavailable">{t('customers.customOffline')}</Body>
      ) : null}

      <InlineError testID="customer-save-error" message={err} />
      <DuplicateSheet visible={!!dups} candidates={dups ?? []} source="phone" onChoose={onDuplicateChoice} onClose={() => { setDups(null); setPending(null); }} />
    </Screen>
  );
}

/** The parts of the form, top to bottom (K10: the first with an error is scrolled into view). */
type FormPart = 'basic' | 'category' | 'everyDays' | 'address' | 'contacts' | 'custom';
const PART_OF: Record<string, FormPart> = {
  name: 'basic', phone: 'basic', email: 'basic', taxId: 'basic', category: 'category', visitEveryDays: 'everyDays',
  address: 'address', city: 'address', pincode: 'address',
};
const PART_ORDER: FormPart[] = ['basic', 'category', 'everyDays', 'address', 'contacts', 'custom'];
function firstPartWithError(errs: FieldErrors, contactErrors: boolean, customOk: boolean): FormPart | null {
  const parts = new Set<FormPart>(Object.keys(errs).map((k) => PART_OF[k]).filter((p): p is FormPart => !!p));
  if (contactErrors) parts.add('contacts');
  if (!customOk) parts.add('custom');
  return PART_ORDER.find((p) => parts.has(p)) ?? null;
}
/** A part of the form that reports where it starts in the scroll content. */
function FormPartView({ part, onY, children }: { part: FormPart; onY: (part: FormPart, y: number) => void; children: ReactNode }) {
  return (
    <View testID={`customer-part-${part}`} onLayout={(e) => onY(part, e.nativeEvent.layout.y)} style={{ gap: spacing.md }}>
      {children}
    </View>
  );
}
