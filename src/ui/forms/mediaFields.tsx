/**
 * PHASE10 §3.2 — the phone controls of the newer form field types: photo, file, signature, qr, geo, datetime, repeat
 * and entity lookup. Values are what the shared engine validates (file ids, `{ lat, lng, accuracy, capturedAt }`, ISO
 * instants, rows). Captured files live in the form's FormFiles context until the record / submission is queued; a
 * file id the phone does not hold (already on the server) shows as "uploaded".
 */
import { resolveUri } from '../../core/fieldwork/fileUri';
import { createContext, useContext, useMemo, useState } from 'react';
import { FlatList, Image, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../core/app';
import type { FilePurpose } from '../../core/fieldwork/contract';
import type { NewFileRef } from '../../core/fieldwork/files';
import type { CaptureSource } from '../../core/media/capture';
import { getFix } from '../../core/location';
import { orgDayOf, orgTimeZone, zonedInstant, zonedParts } from '../../core/orgTime';
import { entityRecordSchema, recordTitle, type EntityRecordView } from '../../core/records/reads';
import type { FormSchema, FormValues } from '../../core/forms/types';
import { formatDateTime, formatDecimal } from '../../i18n';
import { Body, Button, Row, TextField } from '../components';
import { useCapture } from '../fieldwork';
import { useLocalQuery } from '../hooks';
import { Icon } from '../icons';
import { QrScanSheet } from '../qrScan';
import { SignatureSheet } from '../signaturePad';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../theme';
import { isClosedPlace } from './closedPlace';
import { ErrorLine, FieldLabel, FormRenderer, ReadOnlyValue, type FieldProps } from './FormRenderer';
import { DatePickerSheet, formatDateValue, formatTimeValue, Sheet, TimePickerSheet } from './pickers';

// ---- Files of the form being filled -----------------------------------------------------------------------------
export type FormFilesValue = {
  files: NewFileRef[];
  add: (f: NewFileRef) => void;
  purpose: FilePurpose;
  parentType?: string | null;
};
const FormFilesContext = createContext<FormFilesValue | null>(null);
export const FormFilesProvider = FormFilesContext.Provider;
function useFormFiles(): FormFilesValue | null {
  return useContext(FormFilesContext);
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' && v ? [v] : []);

function Thumb({ id, file, testID, onRemove, removeLabel }: { id: string; file: NewFileRef | undefined; testID: string; onRemove?: () => void; removeLabel: string }) {
  const theme = useTheme();
  const { t } = useTranslation();
  // Simulator M15: a file named by saved values is "Uploaded" only when the phone no longer holds it or it went up;
  // otherwise its real state (Waiting / Uploading / Failed / Missing on phone).
  const state = useLocalQuery(() => (file ? Promise.resolve(null) : actions.fileState(id)), [id, !!file]);
  const stateText = state.data && state.data.status !== 'UPLOADED' ? t(`files.state.${state.data.status}`, { defaultValue: t('files.state.PENDING_UPLOAD') }) : t('forms.media.uploaded');
  const pending = !!state.data && state.data.status !== 'UPLOADED';
  return (
    <View testID={testID} style={{ width: 88, gap: 4 }}>
      {file?.mime.startsWith('image/') ? (
        <Image source={{ uri: resolveUri(file.localUri) }} accessibilityIgnoresInvertColors style={{ width: 88, height: 88, borderRadius: radius.md, backgroundColor: theme.primaryBg }} />
      ) : (
        <View testID={`${testID}-state`} accessible accessibilityLabel={file?.fileName ?? stateText} style={{ width: 88, height: 88, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center', padding: 4 }}>
          <Icon name={file ? 'document' : pending ? 'pending' : 'cloudUpload'} size={26} color={theme.primaryText} />
          <Text numberOfLines={2} style={{ color: theme.textMuted, fontSize: font.xs, textAlign: 'center' }}>{file?.fileName ?? (file ? '' : stateText)}</Text>
        </View>
      )}
      {onRemove ? (
        <Pressable testID={`${testID}-remove`} accessibilityRole="button" accessibilityLabel={removeLabel} onPress={onRemove} style={{ minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.danger, fontWeight: '700' }}>{t('media.removeShort')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** photo (file id[]; default max 5) and file (one id, or id[] when maxFiles > 1). */
export function FilesValue(p: FieldProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const ctx = useFormFiles();
  const { capture, busy, sheet } = useCapture();
  const isPhoto = p.field.type === 'photo';
  const max = p.field.maxFiles ?? (isPhoto ? 5 : 1);
  const list = ids(p.value);
  const byId = new Map((ctx?.files ?? []).map((f) => [f.id, f]));
  const set = (next: string[]) => p.onChange(isPhoto || max > 1 ? next : (next[0] ?? null));
  const sources: CaptureSource[] = isPhoto ? photoSources(p.field.ui?.source) : ['document'];
  const add = async (source: CaptureSource) => {
    if (!ctx) return;
    const f = await capture({ purpose: ctx.purpose, source, parentType: ctx.parentType ?? null });
    if (!f) return;
    ctx.add(f);
    set([...list, f.id]);
  };
  return (
    <View style={{ gap: spacing.sm }} testID={p.testID}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {list.map((id, i) => (
          <Thumb key={id} id={id} file={byId.get(id)} testID={`${p.testID}-file-${i}`} removeLabel={t('media.remove', { n: i + 1 })} onRemove={p.readOnly ? undefined : () => set(list.filter((x) => x !== id))} />
        ))}
      </View>
      {!p.readOnly && list.length < max ? (
        ctx ? (
          <Row style={{ flexWrap: 'wrap' }}>
            {sources.map((s) => (
              <Button key={s} testID={`${p.testID}-add-${s}`} variant="secondary" icon={s === 'camera' ? 'camera' : s === 'library' ? 'photo' : 'document'} title={t(`media.add.${s}`)} loading={busy} onPress={() => void add(s)} style={{ flexGrow: 1, flexBasis: 140 }} />
            ))}
          </Row>
        ) : (
          <Body muted>{t('forms.media.notHere')}</Body>
        )
      ) : null}
      <Text style={{ fontSize: font.xs, color: theme.textMuted }}>{t('media.count', { count: list.length, max })}</Text>
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
      {sheet}
    </View>
  );
}
function photoSources(hint: unknown): CaptureSource[] {
  if (hint === 'camera') return ['camera'];
  if (hint === 'library') return ['library'];
  return ['camera', 'library'];
}

/** signature (one file id): tap to sign → pad → preview, re-sign. */
export function SignatureValue(p: FieldProps) {
  const { t } = useTranslation();
  const ctx = useFormFiles();
  const [open, setOpen] = useState(false);
  const id = typeof p.value === 'string' ? p.value : null;
  const file = id ? ctx?.files.find((f) => f.id === id) : undefined;
  return (
    <View style={{ gap: spacing.sm }} testID={p.testID}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      {id ? <Thumb id={id} file={file} testID={`${p.testID}-preview`} removeLabel={t('signature.remove')} onRemove={p.readOnly ? undefined : () => p.onChange(null)} /> : null}
      {!p.readOnly && ctx ? <Button testID={`${p.testID}-sign`} variant="secondary" icon="signature" title={id ? t('signature.again') : t('signature.sign')} onPress={() => setOpen(true)} /> : null}
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
      {ctx ? (
        <SignatureSheet
          visible={open}
          title={p.label}
          testID={`${p.testID}-pad`}
          request={{ purpose: ctx.purpose, parentType: ctx.parentType ?? null }}
          onClose={() => setOpen(false)}
          onDone={(f) => {
            ctx.add(f);
            p.onChange(f.id);
            setOpen(false);
          }}
        />
      ) : null}
    </View>
  );
}

/** qr: text (typed or scanned). */
export function QrValue(p: FieldProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const text = typeof p.value === 'string' ? p.value : '';
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={text} testID={p.testID} />;
  return (
    <View style={{ gap: spacing.xs }}>
      <TextField testID={p.testID} label={p.required ? `${p.label} *` : p.label} value={text} onChangeText={(v) => p.onChange(v === '' ? null : v)} autoCapitalize="characters" autoCorrect={false} maxLength={p.field.maxLength} error={p.error} />
      <Button testID={`${p.testID}-scan`} variant="secondary" icon="qr" title={t('qr.scan')} onPress={() => setOpen(true)} />
      <QrScanSheet visible={open} title={p.label} testID={`${p.testID}-scanner`} onClose={() => setOpen(false)} onScanned={(v) => { p.onChange(v); setOpen(false); }} />
    </View>
  );
}

export type GeoValueShape = { lat: number; lng: number; accuracy?: number | null; capturedAt?: string };
/** geo: capture a fresh fix; above `ui.maxAccuracyM` the person may retry or use it anyway. */
export function GeoValue(p: FieldProps) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [rough, setRough] = useState<GeoValueShape | null>(null);
  const closed = isClosedPlace(p.value);
  const v = !closed && p.value && typeof p.value === 'object' ? (p.value as GeoValueShape) : null;
  const maxAcc = typeof p.field.ui?.maxAccuracyM === 'number' ? (p.field.ui.maxAccuracyM as number) : null;
  const shown = v ? t('forms.geo.value', { lat: v.lat.toFixed(5), lng: v.lng.toFixed(5), acc: v.accuracy != null ? formatDecimal(Math.round(v.accuracy), i18n.language) : '—' }) : '';
  const capture = async () => {
    setBusy(true);
    setFailed(false);
    setRough(null);
    const fix = await getFix(true).catch(() => null);
    setBusy(false);
    if (!fix) return setFailed(true);
    const next: GeoValueShape = { lat: fix.lat, lng: fix.lng, ...(fix.accuracyM != null ? { accuracy: fix.accuracyM } : {}), capturedAt: fix.capturedAt };
    if (maxAcc != null && fix.accuracyM != null && fix.accuracyM > maxAcc) return setRough(next);
    p.onChange(next);
  };
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={closed ? t('forms.geo.hidden') : shown} testID={p.testID} />;
  return (
    <View style={{ gap: spacing.xs }} testID={p.testID}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      {closed ? <Body muted testID={`${p.testID}-hidden`}>{t('forms.geo.hidden')}</Body> : null}
      {v ? <Text testID={`${p.testID}-value`} style={{ color: theme.text, fontSize: font.md }}>{shown}{v.capturedAt ? ` · ${formatDateTime(v.capturedAt, i18n.language)}` : ''}</Text> : null}
      <Button testID={`${p.testID}-capture`} variant="secondary" icon="pin" title={v ? t('forms.geo.again') : t('forms.geo.capture')} loading={busy} onPress={() => void capture()} />
      {failed ? <Body muted testID={`${p.testID}-failed`}>{t('forms.geo.failed')}</Body> : null}
      {rough ? (
        <View style={{ gap: spacing.xs }}>
          <Body muted testID={`${p.testID}-rough`}>{t('forms.geo.rough', { acc: formatDecimal(Math.round(rough.accuracy ?? 0), i18n.language), max: formatDecimal(maxAcc ?? 0, i18n.language) })}</Body>
          <Row>
            <Button testID={`${p.testID}-retry`} variant="secondary" title={t('common.retry')} onPress={() => void capture()} style={{ flex: 1 }} />
            <Button testID={`${p.testID}-use`} title={t('forms.geo.useAnyway')} onPress={() => { p.onChange(rough); setRough(null); }} style={{ flex: 1 }} />
          </Row>
        </View>
      ) : null}
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
    </View>
  );
}

/** datetime: date + time on the organization's clock → ISO instant. */
export function DateTimeInstantValue(p: FieldProps) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const [open, setOpen] = useState<'date' | 'time' | null>(null);
  const iso = typeof p.value === 'string' ? p.value : null;
  const parts = iso ? zonedParts(iso, zone) : null;
  const [draftDate, setDraftDate] = useState<string | null>(null);
  const date = parts?.date ?? draftDate;
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={iso ? formatDateTime(iso, i18n.language) : ''} testID={p.testID} />;
  const box = (key: 'date' | 'time', text: string, placeholder: string) => (
    <Pressable testID={`${p.testID}-${key}`} accessibilityRole="button" accessibilityLabel={`${p.label}: ${text || placeholder}`} onPress={() => setOpen(key)}
      style={{ flex: 1, minHeight: TOUCH_MIN, borderWidth: 1.5, borderColor: p.error ? theme.danger : theme.border, borderRadius: radius.md, backgroundColor: theme.surface, paddingHorizontal: spacing.md, justifyContent: 'center' }}>
      <Text style={{ color: text ? theme.text : theme.textMuted, fontSize: font.md }}>{text || placeholder}</Text>
    </Pressable>
  );
  return (
    <View style={{ gap: spacing.xs }}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {box('date', date ? formatDateValue(date, i18n.language) : '', t('forms.picker.chooseDate'))}
        {box('time', parts ? formatTimeValue(parts.time, i18n.language) : '', t('forms.picker.chooseTime'))}
      </View>
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
      <DatePickerSheet testID={`${p.testID}-date-picker`} visible={open === 'date'} title={p.label} value={date} today={p.today ?? orgDayOf(zone)} lang={i18n.language} clearable
        onClose={() => setOpen(null)}
        onPick={(d) => {
          setOpen(null);
          if (!d) return p.onChange(null);
          if (parts) p.onChange(zonedInstant(d, parts.time, zone));
          else {
            setDraftDate(d);
            setOpen('time');
          }
        }} />
      <TimePickerSheet testID={`${p.testID}-time-picker`} visible={open === 'time'} title={p.label} value={parts?.time ?? null} now={() => zonedParts(new Date().toISOString(), zone)?.time ?? '00:00'} lang={i18n.language} clearable={false}
        onClose={() => setOpen(null)}
        onPick={(tm) => {
          setOpen(null);
          if (tm && date) p.onChange(zonedInstant(date, tm, zone));
        }} />
    </View>
  );
}

/** repeat: row cards (add / remove / move up), min / max rows; each row is the child fields rendered by the same renderer. */
export function RepeatValue(p: FieldProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const rows = Array.isArray(p.value) ? (p.value as FormValues[]) : [];
  const schema = useMemo<FormSchema>(() => ({ schemaVersion: 1, fields: p.field.fields ?? [] }) as FormSchema, [p.field.fields]);
  const max = p.field.maxRows ?? 50;
  const min = p.field.minRows ?? 0;
  const set = (next: FormValues[]) => p.onChange(next);
  return (
    <View style={{ gap: spacing.sm }} testID={p.testID}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      {rows.map((row, i) => (
        <View key={i} testID={`${p.testID}-row-${i}`} style={{ borderWidth: 1, borderColor: theme.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm, backgroundColor: theme.surface }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Text style={{ fontWeight: '700', color: theme.text }}>{t('forms.repeat.row', { n: i + 1 })}</Text>
            {!p.readOnly ? (
              <Row>
                {i > 0 ? <Button testID={`${p.testID}-row-${i}-up`} variant="ghost" title={t('forms.repeat.up')} onPress={() => set(rows.map((r, j) => (j === i - 1 ? rows[i]! : j === i ? rows[i - 1]! : r)))} /> : null}
                {rows.length > min ? <Button testID={`${p.testID}-row-${i}-remove`} variant="ghost" title={t('media.removeShort')} onPress={() => set(rows.filter((_, j) => j !== i))} /> : null}
              </Row>
            ) : null}
          </Row>
          <FormRenderer schema={schema} values={row} onChange={(k, v) => set(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)))} masters={p.masters} showErrors={p.showErrors} readOnly={p.readOnly} testIDPrefix={`${p.testID}-${i}`} />
        </View>
      ))}
      {!p.readOnly && rows.length < max ? <Button testID={`${p.testID}-add`} variant="secondary" icon="add" title={t('forms.repeat.add')} onPress={() => set([...rows, {}])} /> : null}
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
    </View>
  );
}

/** lookup (entity record): my records on the phone offline; online search of everything I may see. */
export function EntityLookupValue(p: FieldProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const online = useApp((s) => s.online);
  const entityKey = p.field.lookup?.entity ?? '';
  const multi = !!p.field.lookup?.multiple;
  const chosen = ids(p.value);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<EntityRecordView[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [local, setLocal] = useState<EntityRecordView[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const loadLocal = async () => {
    const rows = await repos.fieldRecords.list('entity_record').catch(() => []);
    const mine = rows.map((r) => entityRecordSchema.safeParse(r.record)).flatMap((r) => (r.success && r.data.entityKey === entityKey ? [r.data] : []));
    setLocal(mine);
    setNames((n) => ({ ...n, ...Object.fromEntries(mine.map((r) => [r.id, recordTitle(r, []) ?? r.id.slice(0, 8)])) }));
  };
  const search = async () => {
    setSearching(true);
    try {
      const rows = await actions.searchEntityRecords(entityKey, q || null);
      setFound(rows);
      setNames((n) => ({ ...n, ...Object.fromEntries(rows.map((r) => [r.id, recordTitle(r, []) ?? r.id.slice(0, 8)])) }));
    } catch {
      setFound(null);
    } finally {
      setSearching(false);
    }
  };
  const toggle = (id: string) => {
    if (multi) p.onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
    else {
      p.onChange(chosen[0] === id ? null : id);
      setOpen(false);
    }
  };
  const text = chosen.map((id) => names[id] ?? t('forms.lookup.notOnPhone')).join(', ');
  if (p.readOnly) return <ReadOnlyValue label={p.label} help={p.help} text={text} testID={p.testID} />;
  const list = found ?? local.filter((r) => !q || JSON.stringify(r.data).toLowerCase().includes(q.toLowerCase()));
  return (
    <View style={{ gap: spacing.xs }}>
      <FieldLabel text={p.label} help={p.help} required={p.required} />
      <Pressable testID={p.testID} accessibilityRole="button" accessibilityLabel={`${p.label}: ${text || t('forms.lookup.choose')}`}
        onPress={() => { setOpen(true); void loadLocal(); }}
        style={{ minHeight: TOUCH_MIN, borderWidth: 1.5, borderColor: p.error ? theme.danger : theme.border, borderRadius: radius.md, backgroundColor: theme.surface, paddingHorizontal: spacing.md, justifyContent: 'center' }}>
        <Text style={{ color: text ? theme.text : theme.textMuted, fontSize: font.md }}>{text || t('forms.lookup.choose')}</Text>
      </Pressable>
      {p.error ? <ErrorLine text={p.error} testID={`${p.testID}-error`} /> : null}
      <Sheet visible={open} title={p.label} onClose={() => setOpen(false)} testID={`${p.testID}-sheet`} footer={null}>
        <TextField testID={`${p.testID}-search`} label={t('common.search')} value={q} onChangeText={setQ} />
        {online ? <Button testID={`${p.testID}-search-online`} variant="secondary" icon="search" title={t('forms.lookup.searchAll')} loading={searching} onPress={() => void search()} /> : <Body muted>{t('forms.lookup.offline')}</Body>}
        <FlatList
          data={list}
          keyExtractor={(r) => r.id}
          ListEmptyComponent={<Body muted>{t('forms.lookup.none')}</Body>}
          renderItem={({ item }) => (
            <Pressable testID={`${p.testID}-option-${item.id}`} accessibilityRole="button" accessibilityState={{ selected: chosen.includes(item.id) }} onPress={() => toggle(item.id)}
              style={{ minHeight: TOUCH_MIN, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: theme.border }}>
              <Icon name={chosen.includes(item.id) ? 'checkboxOn' : 'checkboxOff'} size={22} color={theme.primaryText} />
              <Text style={{ flex: 1, color: theme.text, fontSize: font.md }}>{recordTitle(item, []) ?? t('records.untitled')}</Text>
            </Pressable>
          )}
        />
      </Sheet>
    </View>
  );
}
