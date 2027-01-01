/**
 * PHASE10 N.9 / N.11 — shared pieces of the field screens: cached online reads (last good copy offline, "as of"),
 * record sync state (waiting / failed / conflict stay visible on the record), status pills from tenant labels,
 * and the evidence capture strip (camera / library / document through the native adapters, permission sheets,
 * thumbnails, remove before queueing).
 */
import { resolveUri } from '../core/fieldwork/fileUri';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Image, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { inFront } from '../core/appFront';
import { ApiError } from '../core/api/types';
import { refusedFieldLabels } from '../core/api/errorText';
import type { Labels } from '../core/api/contracts';
import type { NewFileRef } from '../core/fieldwork/files';
import type { LocalSyncInfo } from '../core/fieldwork/views';
import { CaptureRefused, type CaptureRequest, type CaptureSource } from '../core/media/capture';
import { native } from '../core/native/registry';
import { DevicePermissionError } from '../core/native/types';
import { label as labelOf } from '../core/workflow/workflow';
import { formatDateTime } from '../i18n';
import { Body, Button, Pill, Row } from './components';
import { tellAfterSheet, useDevicePermission } from './devicePermission';
import { useErrorText } from './hooks';
import { Icon } from './icons';
import { InfoNotice } from './moduleGate';
import { font, radius, spacing, TOUCH_MIN, useTheme } from './theme';

// ---- Cached reads ---------------------------------------------------------------------------------------------
export type CachedResult<T, X = object> = { cached: ({ data: T; fetchedAt: number } & X) | null; error?: unknown };

/** Fetch on open (and on reconnect); keep showing the last good copy while offline or after a failure. */
export function useCachedRead<T, X = object>(load: () => Promise<CachedResult<T, X>>, deps: unknown[]) {
  const online = useApp((s) => s.online);
  const depsKey = JSON.stringify(deps);
  const key = `${depsKey}:${online}`;
  const [state, setState] = useState<{ key: string; depsKey: string; res: CachedResult<T, X> } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const asked = useRef(0);
  // always the question on screen now, also from a callback kept from an earlier render
  const latest = useRef({ key, depsKey, load });
  useLayoutEffect(() => {
    latest.current = { key, depsKey, load };
  });
  const fetchNow = useCallback(() => {
    const mine = ++asked.current;
    const q = latest.current;
    return q.load().then((res) => { if (asked.current === mine) setState({ key: q.key, depsKey: q.depsKey, res }); });
  }, []);
  useEffect(() => {
    if (inFront()) {
      void fetchNow();
      return undefined;
    }
    // Nobody looks (screen off, the network comes and goes): asked once, when the app is in front again.
    const back = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      back.remove();
      void fetchNow();
    });
    return () => back.remove();
  }, [fetchNow, key]);
  const reload = useCallback(async () => {
    setRefreshing(true);
    await fetchNow();
    setRefreshing(false);
  }, [fetchNow]);
  const same = state?.depsKey === depsKey;
  return {
    cached: same ? state!.res.cached : null,
    data: same ? (state!.res.cached?.data ?? null) : null,
    fetchedAt: same ? (state!.res.cached?.fetchedAt ?? null) : null,
    error: same ? (state!.res.error ?? null) : null,
    loading: refreshing || state?.key !== key,
    reload,
  };
}

/**
 * Why the copy on screen is not fresh: offline in the words of the screen; online, what the server said (busy, a fault) or
 * that it was not reached, with the time of the copy. Nothing while it is fresh.
 */
export function KeptCopyNotice({ fetchedAt, error, testID, offline }: { fetchedAt: number | null; error: unknown; testID: string; offline: { title: string; body?: string } }) {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  if (!fetchedAt || (online && !error)) return null;
  // the phone has a connection, the server was not reached: neither "offline" nor "No internet connection" is true
  const unreached = error instanceof ApiError && error.code === 'NETWORK_ERROR';
  return online ? (
    <InfoNotice testID={testID} title={unreached ? t('insights.serverNotReached') : errorText(error)} body={t('insights.lastAnswer', { time: formatDateTime(fetchedAt, i18n.language) })} />
  ) : (
    <InfoNotice testID={testID} title={offline.title} body={offline.body} />
  );
}

/** "Shown as of <time>" when the copy on screen is not fresh (offline or the refresh failed). */
export function AsOfNotice({ fetchedAt, error, testID }: { fetchedAt: number | null; error: unknown; testID: string }) {
  const { t, i18n } = useTranslation();
  return <KeptCopyNotice testID={testID} fetchedAt={fetchedAt} error={error} offline={{ title: fetchedAt ? t('field.asOf', { time: formatDateTime(fetchedAt, i18n.language) }) : '' }} />;
}

// ---- Status + sync state --------------------------------------------------------------------------------------
const CATEGORY_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'primary'> = {
  OPEN: 'info', IN_PROGRESS: 'warning', DONE: 'success', CANCELLED: 'neutral',
};

/** A record's workflow status: tenant labels in the user's language, else the code. */
export function StatusPill({ code, labels, category, testID }: { code: string; labels?: Labels | Record<string, string> | null; category?: string | null; testID?: string }) {
  const { t, i18n } = useTranslation();
  if (!code) return null;
  // P11-M147: the tenant's name, else the phone's word for a state of its own, never the code
  const name = labelOf(labels ?? undefined, i18n.language) || t([`status.${code}`, `approvals.status.${code}`], { defaultValue: t('common.unknownCode') });
  return <Pill testID={testID} label={name} tone={CATEGORY_TONE[category ?? ''] ?? 'neutral'} />;
}

/**
 * What the phone still holds for a record: "Waiting to sync" (with the queued action), "Failed" / "Conflict" with the
 * server's reason. Nothing is hidden: the Sync centre has the full card (retry / discard / keep mine).
 */
export function RecordSyncState({ sync, actionLabel, fieldLabel, testID }: { sync: LocalSyncInfo | null; actionLabel?: (action: string) => string; fieldLabel?: (key: string) => string | null; testID: string }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  if (!sync?.status) return null;
  // Simulator round 3: a refused record names its fields at once (not only after Save is tapped).
  const fields = fieldLabel && sync.lastErrorCode ? refusedFieldLabels(new ApiError(sync.lastErrorCode as never, '', false, sync.lastErrorDetails ?? undefined), fieldLabel) : [];
  const bad = sync.status === 'FAILED' || sync.status === 'CONFLICT' || sync.status === 'BLOCKED_BY_POLICY';
  const what = sync.pendingAction ? (actionLabel?.(sync.pendingAction) ?? sync.pendingAction) : null;
  return (
    <View testID={testID} style={{ gap: spacing.xs }}>
      <Row style={{ flexWrap: 'wrap' }}>
        <Pill testID={`${testID}-${sync.status}`} icon={bad ? 'warning' : 'pending'} tone={bad ? 'danger' : 'info'} label={t(`status.${sync.status}`)} />
        {what && !bad ? <Body muted>{t('field.waitingAction', { action: what })}</Body> : null}
        {sync.localOnly && !bad ? <Body muted>{t('field.onlyOnPhone')}</Body> : null}
      </Row>
      {bad && sync.lastErrorCode ? (
        <Body testID={`${testID}-reason`}>{errorText(new ApiError(sync.lastErrorCode as never, '', false, sync.lastErrorDetails ?? undefined))}</Body>
      ) : null}
      {fields.length ? <Body testID={`${testID}-fields`}>{t('field.refusedFields', { count: fields.length, fields: fields.join(', ') })}</Body> : null}
      {bad ? <Body muted>{t('field.seeSyncCentre')}</Body> : null}
    </View>
  );
}

// ---- Evidence capture -----------------------------------------------------------------------------------------
/**
 * Capture through the native adapters. Asks for the OS permission first (rationale / settings sheet); a cancelled
 * pick returns null quietly; a refusal (type / size / storage) is explained.
 */
export function useCapture() {
  const { t } = useTranslation();
  const camera = useDevicePermission('camera');
  const photos = useDevicePermission('photos');
  const [busy, setBusy] = useState(false);
  const capture = useCallback(
    async (req: CaptureRequest): Promise<NewFileRef | null> => {
      if (req.source === 'camera' && !(await camera.ensure())) {
        // No sheet can help here (a simulator against a live API, P10-MS22): say it instead of doing nothing.
        const st = await native().permissions.status('camera').catch(() => null);
        if (st?.state === 'unavailable') {
          await tellAfterSheet(t('media.refusedTitle'), t('media.refused.NO_CAMERA'), t('common.ok'));
        }
        return null;
      }
      if (req.source === 'library' && !(await photos.ensure())) return null;
      setBusy(true);
      try {
        return await actions.captureMedia(req);
      } catch (e) {
        if (e instanceof DevicePermissionError) return null;
        if (e instanceof CaptureRefused) {
          const mb = typeof e.detail?.maxBytes === 'number' ? Math.round((e.detail.maxBytes as number) / 1048576) : null;
          await tellAfterSheet(t('media.refusedTitle'), t(`media.refused.${e.reason}`, { mb }), t('common.ok'));
          return null;
        }
        await tellAfterSheet(t('media.refusedTitle'), t('media.failed'), t('common.ok'));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [camera, photos, t],
  );
  return { capture, busy, sheet: <>{camera.sheet}{photos.sheet}</> };
}

const SOURCE_ICON: Record<CaptureSource, 'camera' | 'photo' | 'document' | 'signature'> = { camera: 'camera', library: 'photo', document: 'document', signature: 'signature' };

/**
 * Evidence files of one record before it is queued: thumbnails (photos) or file rows, a remove button each, and add
 * buttons for the allowed sources up to `max`. `testID` prefixes every element.
 */
export function EvidenceStrip({ files, onChange, request, sources, max, testID, label, required }: {
  files: NewFileRef[];
  onChange: (next: NewFileRef[]) => void;
  request: Omit<CaptureRequest, 'source'>;
  sources: readonly CaptureSource[];
  max: number;
  testID: string;
  label: string;
  required?: boolean;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { capture, busy, sheet } = useCapture();
  const add = async (source: CaptureSource) => {
    const f = await capture({ ...request, source });
    if (f) onChange([...files, f]);
  };
  const full = files.length >= max;
  return (
    <View testID={testID} style={{ gap: spacing.sm }}>
      <Text style={{ fontSize: font.sm, fontWeight: '700', color: theme.text }}>
        {label}
        {required ? ` · ${t('media.required')}` : ''} ({t('media.count', { count: files.length, max })})
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {files.map((f, i) => (
          <View key={f.id} testID={`${testID}-file-${i}`} style={{ width: 88, gap: 4 }}>
            {f.mime.startsWith('image/') ? (
              <Image source={{ uri: resolveUri(f.localUri) }} accessibilityIgnoresInvertColors style={{ width: 88, height: 88, borderRadius: radius.md, backgroundColor: theme.primaryBg }} />
            ) : (
              <View style={{ width: 88, height: 88, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="document" size={28} color={theme.primaryText} />
              </View>
            )}
            <Pressable
              testID={`${testID}-remove-${i}`}
              accessibilityRole="button"
              accessibilityLabel={t('media.remove', { n: i + 1 })}
              onPress={() => onChange(files.filter((x) => x.id !== f.id))}
              style={{ minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ color: theme.danger, fontWeight: '700' }}>{t('media.removeShort')}</Text>
            </Pressable>
          </View>
        ))}
      </View>
      {!full ? (
        <Row style={{ flexWrap: 'wrap' }}>
          {sources.map((s) => (
            <Button key={s} testID={`${testID}-add-${s}`} variant="secondary" icon={SOURCE_ICON[s]} title={t(`media.add.${s}`)} loading={busy} onPress={() => void add(s)} style={{ flexGrow: 1, flexBasis: 140 }} />
          ))}
        </Row>
      ) : null}
      {sheet}
    </View>
  );
}

/** Small labelled value row used on detail cards. */
export function Fact({ label, value, testID }: { label: string; value: ReactNode; testID?: string }) {
  const theme = useTheme();
  return (
    <View testID={testID} style={{ flexDirection: 'row', gap: spacing.md, justifyContent: 'space-between', alignItems: 'flex-start' }}>
      <Text style={{ color: theme.textMuted, fontSize: font.sm, flexShrink: 0, maxWidth: '45%' }}>{label}</Text>
      {typeof value === 'string' ? <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '600', flex: 1, textAlign: 'right' }}>{value}</Text> : value}
    </View>
  );
}

/** Review M16: a list the server had more of than the phone could read says so (never cut off silently). */
export function ListCutNotice({ list, testID }: { list: unknown; testID: string }) {
  const { t } = useTranslation();
  const cut = !!list && typeof list === 'object' && (list as { truncated?: unknown }).truncated === true;
  if (!cut) return null;
  const items = Array.isArray(list) ? list : Array.isArray((list as { people?: unknown }).people) ? ((list as { people: unknown[] }).people) : [];
  const total = typeof (list as { total?: unknown }).total === 'number' ? (list as { total: number }).total : null;
  return <Body muted testID={testID}>{total !== null ? t('team.listCut', { count: items.length, total }) : t('team.listCutNoTotal', { count: items.length })}</Body>;
}
