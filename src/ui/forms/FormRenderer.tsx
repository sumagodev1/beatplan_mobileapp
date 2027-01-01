/**
 * React Native form renderer (PHASE6_CONTRACT §3/§8, BUILD_GUIDE F.3.2). One schema, one engine (core/forms/engine):
 * visibility, required, read-only and calculated values come from `evaluate`, errors from its stable codes (i18n).
 * All 22 engine types (PHASE10 §3.2): the Phase 6 set here, photo / file / signature / qr / geo / datetime / repeat /
 * entity lookup in mediaFields.tsx (files through the FormFiles context). A type unknown to this build renders a clear
 * "update the app / use the web" placeholder.
 * Large text: nothing has a fixed height and every label wraps. Dark mode: theme colours only.
 */
import { useMemo, useState } from 'react';
import { useSheetStatusBar } from '../statusBar';
import { FlatList, Modal, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { CoverInModal } from '../contentCover';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sheetBottomPadding, useKeyboardHeight } from '../keyboard';
import { useTranslation } from 'react-i18next';
import { evaluate, isEmpty, isMultiValue, masterKeyOf, optionsOf, phoneContextData } from '../../core/forms/engine';
import { orgClockNow, orgToday, useApp } from '../../core/app';
import { orgDayOf, orgTimeZone } from '../../core/orgTime';
import { parentFieldOf, type EngineContext, type FormError, type FormField, type FormSchema, type FormValues, type MasterOption } from '../../core/forms/types';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../theme';
import { Icon } from '../icons';
import { Button, TextField } from '../components';
import { ErrorAnchor } from '../firstError';
import { errorText, localize } from './formText';
import { DatePickerSheet, formatDateValue, formatTimeValue, parseDateValue, parseTimeValue, TimePickerSheet } from './pickers';
import { isSupported, LOCALE_TAG, webContext } from '../../i18n';
import { FIELD_TYPES } from '../../generated/form-engine';
import { DateTimeInstantValue, EntityLookupValue, FilesValue, GeoValue, QrValue, RepeatValue, SignatureValue } from './mediaFields';
import { latinDigits } from '../../core/digits';

/** PHASE10 §3.2: every engine field type renders on the phone; only a type unknown to this build is "unsupported". */
export const RN_SUPPORTED_TYPES = FIELD_TYPES;
const SUPPORTED = new Set<string>(RN_SUPPORTED_TYPES);
/** Up to this many options are shown as chips; more open a searchable list. */
const CHIP_LIMIT = 6;

export function isRenderable(f: FormField): boolean {
  if (!SUPPORTED.has(f.type)) return false;
  return !(f.type === 'lookup' && !f.lookup?.master && !f.lookup?.entity);
}

/** A form needs the web / a newer app when a visible field cannot be rendered here. */
export function unsupportedFields(schema: FormSchema): FormField[] {
  return (schema.fields ?? []).filter((f) => !isRenderable(f));
}

export type FormRendererProps = {
  schema: FormSchema;
  values: FormValues;
  onChange?: (key: string, value: unknown) => void;
  /** Master lists by list key (from the offline `masters` dataset): value = master code. */
  masters?: Record<string, MasterOption[]>;
  /** Show every error (after a submit attempt); otherwise only for fields the user touched. */
  showErrors?: boolean;
  /** Whole form read-only. */
  readOnly?: boolean;
  /**
   * Read-only REVIEW of a stored record (an approval request, PHASE6 code review H2): the reviewer sees what the
   * requester submitted, not what the reviewer's own `$ctx` would show. Every field with a stored value is shown
   * whatever its visibility for the reviewer's roles / channel; calculated fields show the STORED value (never
   * recomputed); no required markers. Fields with no stored value follow the engine's visibility. Implies readOnly.
   */
  reviewMode?: boolean;
  /** `today` override (tests / fixtures). Default: the ORGANIZATION's day in the tenant time zone (H1), never the device date. */
  today?: string;
  testIDPrefix?: string;
  /** Record shown / edited: its parts of `$ctx` (entityKey, recordId, state). */
  record?: { entityKey?: string | null; recordId?: string | null; state?: string | null };
  /**
   * Entity auto-numbering (PHASE6_CONTRACT §11.9.3): the server writes this field on create; the phone shows it
   * read-only ("Assigned automatically" while it has no number yet) and never edits it.
   */
  autoNumberField?: string | null;
  /**
   * Phase 11: the stored answers of the record being edited (none for a new one). A date / date-time whose year is
   * outside the range is refused only when it is new or changed: a stored odd value stays readable and never blocks
   * another field.
   */
  previous?: FormValues;
};

export function FormRenderer({ schema, values, onChange, masters, showErrors, readOnly: readOnlyProp, reviewMode, today: todayProp, testIDPrefix = 'form', record, autoNumberField, previous }: FormRendererProps) {
  const { i18n } = useTranslation();
  const readOnly = !!readOnlyProp || !!reviewMode;
  // §11.8.1: `today` is the organization's calendar day (tenant time zone), as the server evaluates it.
  const timeZone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const today = todayProp ?? orgDayOf(timeZone);
  const lang = i18n.language;
  // `$ctx` (§11.9.4): the signed-in person's role keys (bootstrap) + channel MOBILE, built by the engine's buildContextData.
  const userId = useApp((s) => s.bootstrap?.user.id ?? null);
  const roles = useApp((s) => s.bootstrap?.roles);
  const { entityKey = null, recordId = null, state = null } = record ?? {};
  const data = useMemo(() => phoneContextData({ userId, roles }, { entityKey, recordId, state }), [userId, roles, entityKey, recordId, state]);
  const ctx: EngineContext = useMemo(() => ({ today, masters: masters ?? {}, data, years: readOnly ? null : { previous: previous ?? {} } }), [today, masters, data, readOnly, previous]);
  const result = useMemo(() => evaluate(schema, values, ctx), [schema, values, ctx]);
  const shown = useMemo(() => (reviewMode ? reviewVisibility(schema, values, result.visible) : result.visible), [reviewMode, schema, values, result.visible]);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const errorsByPath = useMemo(() => {
    const m: Record<string, FormError[]> = {};
    for (const e of result.errors) (m[e.path] ??= []).push(e);
    return m;
  }, [result.errors]);

  const change = (f: FormField, v: unknown) => {
    setTouched((s) => ({ ...s, [f.key]: true }));
    onChange?.(f.key, v);
    // Dependent lists: a child whose value no longer belongs to the new parent value is cleared.
    for (const child of schema.fields ?? []) {
      if (parentFieldOf(child) !== f.key || isEmpty(values[child.key])) continue;
      const opts = optionsOf(child, { ...values, [f.key]: v }, ctx);
      const current = Array.isArray(values[child.key]) ? (values[child.key] as unknown[]) : [values[child.key]];
      if (opts && current.some((c) => !opts.some((o) => o.value === String(c)))) onChange?.(child.key, isMultiValue(child) ? [] : null);
    }
  };

  const formErrors = (errorsByPath[''] ?? []).filter(() => showErrors);
  return (
    <View style={{ gap: spacing.lg }} testID={testIDPrefix}>
      {formErrors.map((e, i) => (
        <ErrorLine key={`form-${i}`} text={errorText(i18n.t.bind(i18n), e)} />
      ))}
      {(schema.fields ?? []).map((f) => {
        if (!shown[f.key]) return null;
        const errs = showErrors || touched[f.key] ? (errorsByPath[f.key] ?? []) : [];
        const props: FieldProps = {
          field: f,
          label: localize(f.labels, lang) || f.key,
          currency: typeof f.ui?.currency === 'string' ? f.ui.currency : null,
          help: f.help ? localize(f.help, lang) : '',
          value: f.type === 'calculated' && !reviewMode ? result.calculated[f.key] : values[f.key],
          required: !reviewMode && !!result.required[f.key],
          readOnly: !!readOnly || !!result.readOnly[f.key] || f.key === autoNumberField,
          autoNumber: f.key === autoNumberField,
          error: errs.length ? errorText(i18n.t.bind(i18n), errs[0]!) : null,
          options: optionsOf(f, values, ctx) ?? [],
          onChange: (v) => change(f, v),
          testID: `${testIDPrefix}-${f.key}`,
          lang,
          today,
          masters,
          showErrors,
        };
        return (
          <ErrorAnchor key={f.key} label={props.label} error={!!props.error}>
            <FieldView {...props} />
          </ErrorAnchor>
        );
      })}
    </View>
  );
}

/**
 * Review mode (H2): a field is shown when it has a stored value (whatever the reviewer's `$ctx` says) or when the
 * engine shows it; a section is shown when it is visible or any field under it (up to the next section) is shown.
 */
export function reviewVisibility(schema: FormSchema, values: FormValues, visible: Record<string, boolean>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const fields = schema.fields ?? [];
  for (const f of fields) if (f.type !== 'section') out[f.key] = !isEmpty(values[f.key]) || !!visible[f.key];
  fields.forEach((f, i) => {
    if (f.type !== 'section') return;
    let any = false;
    for (let j = i + 1; j < fields.length && fields[j]!.type !== 'section'; j++) any ||= !!out[fields[j]!.key];
    out[f.key] = !!visible[f.key] || any;
  });
  return out;
}

export type FieldProps = {
  field: FormField; label: string; help: string; value: unknown; required: boolean; readOnly: boolean; error: string | null;
  options: MasterOption[]; onChange: (v: unknown) => void; testID: string; lang: string; today?: string;
  /** currency: ISO code from the renderer hint `ui.currency` (display only). */
  currency?: string | null;
  /** The entity's auto-numbered field (§11.9.3): read-only, "Assigned automatically" until the server numbers it. */
  autoNumber?: boolean;
  /** repeat rows render their child fields with the same masters / error display. */
  masters?: Record<string, MasterOption[]>;
  showErrors?: boolean;
};

function FieldView(p: FieldProps) {
  if (!isRenderable(p.field)) return <UnsupportedField {...p} />;
  switch (p.field.type) {
    case 'section': return <SectionHeader {...p} />;
    case 'text':
    case 'longtext': return <TextValue {...p} />;
    case 'number':
    case 'decimal':
    case 'currency': return <NumberValue {...p} />;
    case 'date':
    case 'time': return <DateTimeValue {...p} />;
    case 'checkbox': return <CheckboxValue {...p} />;
    case 'rating': return <RatingValue {...p} />;
    case 'calculated': return <CalculatedValue {...p} />;
    case 'multiselect': return <ChoiceValue {...p} multi />;
    case 'lookup': return p.field.lookup?.entity && !p.field.lookup.master ? <EntityLookupValue {...p} /> : <ChoiceValue {...p} multi={isMultiValue(p.field)} />;
    // PHASE10 §3.2.
    case 'photo':
    case 'file': return <FilesValue {...p} />;
    case 'signature': return <SignatureValue {...p} />;
    case 'qr': return <QrValue {...p} />;
    case 'geo': return <GeoValue {...p} />;
    case 'datetime': return <DateTimeInstantValue {...p} />;
    case 'repeat': return <RepeatValue {...p} />;
    default: return <ChoiceValue {...p} multi={false} />;
  }
}

/** Label of an input; required fields carry " *" (the engine decides, incl. requiredIf). */
function useLabelText(p: Pick<FieldProps, 'label' | 'required'>) {
  return p.required ? `${p.label} *` : p.label;
}

export function FieldLabel({ text, help, required }: { text: string; help?: string; required?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ fontSize: font.sm, fontWeight: '700', color: t.text }} accessibilityLabel={required ? `${text}, ${tr('forms.required')}` : text}>
        {text}
        {required ? <Text style={{ color: t.danger }}> *</Text> : null}
      </Text>
      {help ? <Text style={{ fontSize: font.xs, color: t.textMuted, lineHeight: 18 }}>{help}</Text> : null}
    </View>
  );
}

export function ErrorLine({ text, testID }: { text: string; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} accessibilityRole="alert" style={{ color: t.danger, fontSize: font.sm }}>
      {text}
    </Text>
  );
}

function SectionHeader({ label, help, testID }: FieldProps) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: spacing.xs, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: t.border }} accessibilityRole="header">
      <Text style={{ fontSize: font.lg, fontWeight: '800', color: t.text }}>{label}</Text>
      {help ? <Text style={{ fontSize: font.sm, color: t.textMuted }}>{help}</Text> : null}
    </View>
  );
}

export function ReadOnlyValue({ label, help, text, testID, required, empty }: { label: string; help: string; text: string; testID: string; required?: boolean; empty?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const none = empty ?? tr('forms.noValue');
  return (
    <View style={{ gap: spacing.xs }} testID={testID} accessible accessibilityLabel={`${label}: ${text || none}`}>
      <FieldLabel text={label} help={help} required={required} />
      <Text style={{ fontSize: font.md, color: text ? t.text : t.textMuted, lineHeight: font.md * 1.4 }}>{text || none}</Text>
    </View>
  );
}

function TextValue(p: FieldProps) {
  const label = useLabelText(p);
  const { t: tr } = useTranslation();
  if (p.readOnly) {
    const empty = p.autoNumber ? tr('forms.autoNumberAssigned') : undefined;
    return <ReadOnlyValue label={p.label} help={p.help} text={p.value == null ? '' : String(p.value)} testID={p.testID} empty={empty} />;
  }
  return (
    <View style={{ gap: spacing.xs }}>
      <TextField
        testID={p.testID}
        label={label}
        value={typeof p.value === 'string' ? p.value : p.value == null ? '' : String(p.value)}
        onChangeText={(v) => p.onChange(v === '' ? null : v)}
        multiline={p.field.type === 'longtext'}
        maxLength={p.field.maxLength}
        error={p.error}
        accessibilityHint={p.help || undefined}
      />
      {p.help ? <HelpText text={p.help} /> : null}
    </View>
  );
}

function HelpText({ text }: { text: string }) {
  const t = useTheme();
  return <Text style={{ fontSize: font.xs, color: t.textMuted, lineHeight: 18 }}>{text}</Text>;
}

/** Parses typed digits; keeps what was typed (TYPE error) instead of silently changing it. */
export function parseNumberInput(text: string): number | string | null {
  const s = text.trim().replace(/\s+/g, '');
  if (s === '') return null;
  if (!/^-?\d*\.?\d*$/.test(s) || s === '-' || s === '.') return s;
  const n = Number(s);
  return Number.isFinite(n) ? n : s;
}

export function formatNumber(v: unknown, lang: string, f: Pick<FormField, 'type'>, currency?: string | null): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v == null ? '' : String(v);
  // Simulator low (Marathi mixed digit styles): the app's one locale tag per language (Latin digits everywhere).
  const tag = LOCALE_TAG[isSupported(lang) ? lang : 'en'];
  try {
    const n = latinDigits(v.toLocaleString(tag, { maximumFractionDigits: f.type === 'number' ? 0 : 2, minimumFractionDigits: f.type === 'currency' ? 2 : 0 }));
    return f.type === 'currency' && currency ? `${currency} ${n}` : n;
  } catch {
    return String(v);
  }
}

function NumberValue(p: FieldProps) {
  const label = useLabelText(p);
  const [text, setText] = useState(p.value == null ? '' : String(p.value));
  const [seen, setSeen] = useState<unknown>(p.value);
  // Follow outside changes (reset, server value) without fighting partial input like "12." (derived state).
  if (seen !== p.value) {
    setSeen(p.value);
    if (parseNumberInput(text) !== (p.value ?? null)) setText(p.value == null ? '' : String(p.value));
  }
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={formatNumber(p.value, p.lang, p.field, p.currency)} testID={p.testID} />;
  const prefix = p.field.type === 'currency' && p.currency ? `${label} (${p.currency})` : label;
  return (
    <View style={{ gap: spacing.xs }}>
      <TextField
        testID={p.testID}
        label={prefix}
        value={text}
        keyboardType={p.field.type === 'number' ? 'number-pad' : 'decimal-pad'}
        onChangeText={(v) => {
          setText(v);
          p.onChange(parseNumberInput(v));
        }}
        error={p.error}
      />
      {p.help ? <HelpText text={p.help} /> : null}
    </View>
  );
}

/**
 * Date / time (UI review MM2): a button showing the value in the user's language opens a JS calendar or time picker
 * (ui/forms/pickers); "Today" / "Now" fill it in one tap; "Type instead" shows the typed YYYY-MM-DD / HH:MM field as
 * a fallback. A value that does not parse (typed wrong, older data) keeps the typed field open so it can be fixed.
 */
function DateTimeValue(p: FieldProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const isDate = p.field.type === 'date';
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const display = isDate ? formatDateValue(p.value, p.lang) : formatTimeValue(p.value, p.lang);
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={display} testID={p.testID} />;
  // Phase 11: today and "Now" on the organization's clock, never the UTC date or the device's time
  const today = p.today ?? orgToday();
  const now = () => (isDate ? today : orgClockNow());
  const hasValue = !isEmpty(p.value);
  const parsed = isDate ? parseDateValue(p.value) : parseTimeValue(p.value);
  const showTyped = typing || (hasValue && !parsed);
  const format = isDate ? tr('forms.dateFormat') : tr('forms.timeFormat');
  const choose = isDate ? tr('forms.picker.chooseDate') : tr('forms.picker.chooseTime');
  const pick = (v: string | null) => {
    setOpen(false);
    p.onChange(v);
  };
  return (
    <View style={{ gap: spacing.xs }}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      <Pressable
        testID={p.testID}
        accessibilityRole="button"
        accessibilityLabel={`${p.required ? `${p.label}, ${tr('forms.required')}` : p.label}: ${display || choose}`}
        accessibilityHint={isDate ? tr('forms.picker.openDate') : tr('forms.picker.openTime')}
        onPress={() => setOpen(true)}
        style={{
          minHeight: TOUCH_MIN, borderWidth: 1.5, borderColor: p.error ? t.danger : t.border, borderRadius: radius.md, backgroundColor: t.surface,
          paddingHorizontal: spacing.md, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
        }}
      >
        <Icon name={isDate ? 'calendar' : 'clock'} size={20} color={t.primaryText} />
        <Text style={{ flex: 1, fontSize: font.md, color: display ? t.text : t.textMuted }}>{display || choose}</Text>
        <Icon name="chevronDown" size={20} color={t.textMuted} />
      </Pressable>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        <Button testID={`${p.testID}-now`} variant="ghost" icon={isDate ? 'calendar' : 'clock'} title={isDate ? tr('forms.today') : tr('forms.now')} onPress={() => p.onChange(now())} />
        {hasValue && !parsed ? null : (
          <Button testID={`${p.testID}-type`} variant="ghost" title={typing ? tr('forms.picker.usePicker') : tr('forms.picker.typeInstead')} onPress={() => setTyping((v) => !v)} />
        )}
      </View>
      {showTyped ? (
        <TextField
          testID={`${p.testID}-input`}
          label={`${p.label} (${format})`}
          placeholder={format}
          value={p.value == null ? '' : String(p.value)}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          onChangeText={(v) => p.onChange(v.trim() === '' ? null : v.trim())}
          error={p.error}
        />
      ) : p.error ? (
        <ErrorLine text={p.error} testID={`${p.testID}-error`} />
      ) : null}
      {isDate ? (
        <DatePickerSheet
          visible={open} title={p.label} value={p.value} today={today} lang={p.lang} min={p.field.min} max={p.field.max}
          clearable={!p.required} onPick={pick} onClose={() => setOpen(false)} testID={`${p.testID}-picker`}
        />
      ) : (
        <TimePickerSheet
          visible={open} title={p.label} value={p.value} now={now} lang={p.lang} clearable={!p.required}
          onPick={pick} onClose={() => setOpen(false)} testID={`${p.testID}-picker`}
        />
      )}
    </View>
  );
}

function CheckboxValue(p: FieldProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const on = p.value === true;
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={p.value == null ? '' : on ? tr('common.yes') : tr('common.no')} testID={p.testID} />;
  return (
    <View style={{ gap: spacing.xs }}>
      <Pressable
        testID={p.testID}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={p.required ? `${p.label}, ${tr('forms.required')}` : p.label}
        accessibilityHint={p.help || undefined}
        onPress={() => p.onChange(!on)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: TOUCH_MIN }}
      >
        <Icon name={on ? 'checkboxOn' : 'checkboxOff'} size={26} color={on ? t.primaryText : t.textMuted} />
        <Text style={{ flex: 1, fontSize: font.md, color: t.text }}>
          {p.label}
          {p.required ? <Text style={{ color: t.danger }}> *</Text> : null}
        </Text>
      </Pressable>
      {p.help ? <HelpText text={p.help} /> : null}
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
    </View>
  );
}

function RatingValue(p: FieldProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const max = typeof p.field.max === 'number' ? p.field.max : 5;
  const v = typeof p.value === 'number' ? p.value : 0;
  return (
    <View style={{ gap: spacing.xs }}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      <View testID={p.testID} style={{ flexDirection: 'row', flexWrap: 'wrap' }} accessibilityRole="radiogroup" accessibilityLabel={p.label}>
        {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
          <Pressable
            key={n}
            testID={`${p.testID}-${n}`}
            disabled={p.readOnly}
            accessibilityRole="radio"
            accessibilityState={{ checked: v === n, disabled: p.readOnly }}
            accessibilityLabel={tr('forms.ratingOf', { value: n, max })}
            onPress={() => p.onChange(v === n && !p.required ? null : n)}
            style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center' }}
          >
            <Icon name={n <= v ? 'starFill' : 'star'} size={28} color={n <= v ? t.warning : t.textMuted} />
          </Pressable>
        ))}
      </View>
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
    </View>
  );
}

function CalculatedValue(p: FieldProps) {
  const text = typeof p.value === 'number' ? formatNumber(p.value, p.lang, { type: 'decimal' }) : p.value == null ? '' : String(p.value);
  return <ReadOnlyValue label={p.label} help={p.help} text={text} testID={p.testID} />;
}

function ChoiceValue(p: FieldProps & { multi: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [open, setOpen] = useState(false);
  const selected = p.multi ? (Array.isArray(p.value) ? (p.value as unknown[]).map(String) : []) : p.value == null ? [] : [String(p.value)];
  const optLabel = (o: MasterOption) => localize(o.labels, p.lang) || o.value;
  const selectedText = selected.map((v) => {
    const o = p.options.find((x) => x.value === v);
    return o ? optLabel(o) : v;
  }).join(', ');
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={selectedText} testID={p.testID} />;
  const toggle = (v: string) => {
    if (!p.multi) return p.onChange(selected[0] === v && !p.required ? null : v);
    p.onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  };
  const waitingForParent = !!parentFieldOf(p.field) && p.options.length === 0;
  const noOptions = !waitingForParent && p.options.length === 0;
  return (
    <View style={{ gap: spacing.xs }}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      {waitingForParent || noOptions ? (
        <View testID={p.testID}>
          <HelpText text={waitingForParent ? tr('forms.chooseParentFirst') : masterKeyOf(p.field) ? tr('forms.noOptionsOffline') : tr('forms.noOptions')} />
        </View>
      ) : null}
      {p.options.length > 0 && p.options.length <= CHIP_LIMIT && p.field.type !== 'dropdown' && p.field.type !== 'lookup' ? (
        <ChipGroup testID={p.testID} options={p.options} selected={selected} multi={p.multi} label={p.label} onToggle={toggle} optLabel={optLabel} />
      ) : p.options.length > 0 ? (
        <Pressable
          testID={p.testID}
          accessibilityRole="button"
          accessibilityLabel={`${p.label}: ${selectedText || tr('forms.choose')}`}
          accessibilityHint={tr('forms.openList')}
          onPress={() => setOpen(true)}
          style={{
            minHeight: TOUCH_MIN, borderWidth: 1.5, borderColor: p.error ? t.danger : t.border, borderRadius: radius.md, backgroundColor: t.surface,
            paddingHorizontal: spacing.md, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
          }}
        >
          <Text style={{ flex: 1, fontSize: font.md, color: selectedText ? t.text : t.textMuted }}>{selectedText || tr('forms.choose')}</Text>
          <Icon name="chevronDown" size={20} color={t.textMuted} />
        </Pressable>
      ) : null}
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
      <OptionSheet
        visible={open}
        title={p.label}
        options={p.options}
        selected={selected}
        multi={p.multi}
        optLabel={optLabel}
        onToggle={(v) => {
          toggle(v);
          if (!p.multi) setOpen(false);
        }}
        onClose={() => setOpen(false)}
        testID={`${p.testID}-sheet`}
      />
    </View>
  );
}

function ChipGroup({ testID, options, selected, multi, label, onToggle, optLabel }: {
  testID: string; options: MasterOption[]; selected: string[]; multi: boolean; label: string; onToggle: (v: string) => void; optLabel: (o: MasterOption) => string;
}) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }} accessibilityRole={multi ? undefined : 'radiogroup'} accessibilityLabel={label}>
      {options.map((o) => {
        const on = selected.includes(o.value);
        return (
          <Pressable
            key={o.value}
            testID={`${testID}-${o.value}`}
            accessibilityRole={multi ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: on }}
            accessibilityLabel={optLabel(o)}
            onPress={() => onToggle(o.value)}
            style={{
              minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radius.pill,
              borderWidth: 1.5, borderColor: on ? t.primary : t.border, backgroundColor: on ? t.primary : t.surface, flexDirection: 'row', alignItems: 'center', gap: spacing.xs,
            }}
          >
            {multi ? <Icon name={on ? 'checkboxOn' : 'checkboxOff'} size={18} color={on ? t.onPrimary : t.textMuted} /> : null}
            <Text style={{ color: on ? t.onPrimary : t.text, fontWeight: on ? '700' : '500', flexShrink: 1 }}>{optLabel(o)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function OptionSheet({ visible, title, options, selected, multi, optLabel, onToggle, onClose, testID }: {
  visible: boolean; title: string; options: MasterOption[]; selected: string[]; multi: boolean; optLabel: (o: MasterOption) => string;
  onToggle: (v: string) => void; onClose: () => void; testID: string;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [q, setQ] = useState('');
  const shown = q.trim() ? options.filter((o) => optLabel(o).toLowerCase().includes(q.trim().toLowerCase())) : options;
  // K4: on Android the Modal shows once the status-bar colour is set
  const open = useSheetStatusBar(visible, t.isDark);
  // Android report 1 K1 / K3: the list ends above the keyboard (search open) and the navigation bar; Android only
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight(); // F4: the iPhone too
  const android = Platform.OS === 'android';
  return (
    <Modal visible={open} animationType="slide" onRequestClose={onClose} transparent={false}>
      <View testID={testID} style={{ flex: 1, backgroundColor: t.bg, padding: spacing.lg, paddingTop: android ? Math.max(insets.top + spacing.sm, spacing.xxl) : spacing.xxl, paddingBottom: spacing.lg + (android ? sheetBottomPadding(insets.bottom, keyboard) : keyboard), gap: spacing.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Text accessibilityRole="header" style={{ flex: 1, fontSize: font.lg, fontWeight: '800', color: t.text }}>{title}</Text>
          <Button testID={`${testID}-done`} variant="ghost" title={tr('forms.done')} onPress={onClose} />
        </View>
        {options.length > 8 ? (
          <TextInput
            testID={`${testID}-search`}
            value={q}
            onChangeText={setQ}
            placeholder={tr('common.search')}
            placeholderTextColor={t.textMuted}
            accessibilityLabel={tr('common.search')}
            style={{ minHeight: TOUCH_MIN, borderWidth: 1.5, borderColor: t.border, borderRadius: radius.md, paddingHorizontal: spacing.md, color: t.text, backgroundColor: t.surface }}
          />
        ) : null}
        <FlatList
          data={shown}
          keyExtractor={(o) => o.value}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const on = selected.includes(item.value);
            return (
              <Pressable
                testID={`${testID}-${item.value}`}
                accessibilityRole={multi ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: on }}
                accessibilityLabel={optLabel(item)}
                onPress={() => onToggle(item.value)}
                style={{ minHeight: TOUCH_MIN, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: t.border }}
              >
                <Icon name={multi ? (on ? 'checkboxOn' : 'checkboxOff') : on ? 'check' : 'circle'} size={22} color={on ? t.primaryText : t.textMuted} />
                <Text style={{ flex: 1, fontSize: font.md, color: t.text }}>{optLabel(item)}</Text>
              </Pressable>
            );
          }}
          ListEmptyComponent={<Text style={{ color: t.textMuted, padding: spacing.lg }}>{tr('forms.noMatches')}</Text>}
        />
      </View>
      <CoverInModal />
    </Modal>
  );
}

function UnsupportedField({ label, testID, field }: FieldProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View
      testID={`${testID}-unsupported`}
      accessible
      accessibilityLabel={`${label}. ${tr('forms.unsupported', webContext())}`}
      style={{ gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, backgroundColor: t.infoBg }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <Icon name="info" size={18} color={t.info} />
        <Text style={{ flex: 1, fontSize: font.sm, fontWeight: '700', color: t.text }}>{label}</Text>
      </View>
      <Text style={{ fontSize: font.sm, color: t.text, lineHeight: 20 }}>{tr('forms.unsupported', webContext())}</Text>
      <Text style={{ fontSize: font.xs, color: t.textMuted }}>{tr('forms.unsupportedType', { type: field.type })}</Text>
    </View>
  );
}

/** Master options for a schema from the offline `masters` dataset (value = master code, parent = parent code). */
export function masterKeysOf(schema: FormSchema): string[] {
  return [...new Set((schema.fields ?? []).map(masterKeyOf).filter((k): k is string => !!k))];
}
