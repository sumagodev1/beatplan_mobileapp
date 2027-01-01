/**
 * PHASE10 §11.9.2 — the parts of the customer page that come from the server: photos (short-lived links, held only while
 * the page is open) and the activity list (first page kept for offline). The rest of the page stays offline-first.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router } from 'expo-router';
import { Image, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { env } from '../config/env';
import { actions, repos, useApp } from '../core/app';
import { isNoAccess, type ApiError } from '../core/api/types';
import { canViewCustomerActivity } from '../core/authz';
import { clearPictureCache, nativeFs } from '../core/fieldwork/localFiles';
import { resolveUploadUrl } from '../core/fieldwork/uploadPut';
import { MASTER_LIST } from '../core/masterLists';
import { PHOTO_CLOSED, linksExpired, type CustomerPhoto, type CustomerTimelineItem } from '../core/mine/reads';
import { visitStateNamed } from '../core/workflow/visitWorkflow';
import { label, stateOf } from '../core/workflow/workflow';
import { formatDate, formatDateTime } from '../i18n';
import { Body, Button, Card, Loading, Pill, Row, SectionLabel } from './components';
import { useMasters } from './customers';
import { AsOfNotice, StatusPill, useCachedRead } from './fieldwork';
import { Sheet } from './forms/pickers';
import { useErrorText, useLocalQuery } from './hooks';
import { Icon, type IconName } from './icons';
import { radius, spacing, useTheme } from './theme';

const THUMB = 96;
/** A picture that fails sooner than this after its list came is broken, not expired: no new list is asked for. */
const RELOAD_AFTER_MS = 30_000;

/** `expiresAt` is a server time: a phone clock that runs ahead must not call a fresh link expired. */
const expired = (p: CustomerPhoto) => linksExpired([p], Date.now() - (useApp.getState().clockOffsetMs ?? 0));
/** A photo with a link; one without is closed to this person (§4.2d). */
type OpenPhoto = CustomerPhoto & { downloadUrl: string };
const isOpen = (p: CustomerPhoto): p is OpenPhoto => p.downloadUrl !== null;
const olderThan = (at: number, ms: number) => Date.now() - at > ms;

type PhotoState = { key: string; photos: CustomerPhoto[] | null; error: unknown; at: number };

function usePhotos(id: string) {
  const online = useApp((s) => s.online);
  const key = `${id}:${online}`;
  const [state, setState] = useState<PhotoState | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    const next = await actions.customerPhotos(id).then(
      (photos) => ({ photos, error: null as unknown }),
      (error: unknown) => ({ photos: null, error }),
    );
    if (!alive.current) return;
    // Pictures already on the page stay when the phone goes offline or a refresh fails.
    setState((cur) => ({ key, photos: next.photos ?? (cur?.key.startsWith(`${id}:`) ? cur.photos : null), error: next.error, at: Date.now() }));
  }, [id, key]);
  useEffect(() => {
    void load();
  }, [load]);
  return { photos: state?.photos ?? null, error: state?.error ?? null, at: state?.at ?? 0, loading: state?.key !== key, online, load };
}

export function CustomerPhotos({ customerId, name }: { customerId: string; name: string }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const q = usePhotos(customerId);
  const mine = useLocalQuery(() => actions.waitingCustomerPhotos(customerId), [customerId]);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    clearPictureCache(nativeFs);
    return () => clearPictureCache(nativeFs);
  }, []);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const known = new Set((q.photos ?? []).map((p) => p.fileId));
  const waiting = (mine.data ?? []).filter((f) => !known.has(f.id));
  const photos = q.photos ?? [];
  const open = photos.filter(isOpen).find((p) => p.fileId === openId) ?? null;

  const refreshLinks = () => {
    setBroken(new Set());
    void q.load();
  };
  // The key of a broken picture is its link: a new link is a new chance. A list that just came is not asked for again
  // (review 2 no. 9): with a wrong clock every new link would look expired, and request and error would never end.
  const mayRefresh = () => q.online && olderThan(q.at, RELOAD_AFTER_MS);
  const onError = (p: OpenPhoto) => {
    if (mayRefresh()) refreshLinks();
    else setBroken((s) => new Set(s).add(p.downloadUrl));
  };
  const show = (p: OpenPhoto) => {
    if ((expired(p) || broken.has(p.downloadUrl)) && mayRefresh()) refreshLinks();
    setOpenId(p.fileId);
  };
  const a11y = (p: CustomerPhoto, n: number) =>
    t('fieldScreens.customer.photoLabel', { n, name, when: p.createdAt ? formatDateTime(p.createdAt, i18n.language) : '' });
  const picture = (p: OpenPhoto, size: { width: number | '100%'; height: number }, contain: boolean, testID: string) =>
    broken.has(p.downloadUrl) ? (
      <View testID={`${testID}-broken`} style={{ ...size, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="photo" size={28} color={theme.textMuted} />
      </View>
    ) : (
      <Image testID={testID} source={{ uri: resolveUploadUrl(p.downloadUrl, env.apiBaseUrl) }} resizeMode={contain ? 'contain' : 'cover'} onError={() => onError(p)} accessibilityIgnoresInvertColors style={{ ...size, borderRadius: radius.md, backgroundColor: theme.primaryBg }} />
    );

  const missing = (q.error as ApiError | null)?.code === 'NOT_FOUND';
  return (
    <View testID="customer-photos" style={{ gap: spacing.sm }}>
      <SectionLabel text={t('customers.photos')} />
      {photos.length || waiting.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {waiting.map((f) => (
            <View key={f.id} testID={`customer-photo-waiting-${f.id}`} accessible accessibilityLabel={t(f.failed ? 'fieldScreens.customer.photoFailed' : 'fieldScreens.customer.photoWaiting')} style={{ width: THUMB, gap: spacing.xs }}>
              <Image source={{ uri: f.uri }} accessibilityIgnoresInvertColors style={{ width: THUMB, height: THUMB, borderRadius: radius.md, backgroundColor: theme.primaryBg }} />
              <Pill tone={f.failed ? 'danger' : 'info'} icon={f.failed ? 'warning' : 'pending'} label={t(f.failed ? 'files.state.FAILED' : 'files.state.PENDING_UPLOAD')} />
            </View>
          ))}
          {photos.map((p, i) => (isOpen(p) ? (
            <Pressable key={p.fileId} testID={`customer-photo-${i}`} accessibilityRole="imagebutton" accessibilityLabel={a11y(p, i + 1)} onPress={() => show(p)}>
              {picture(p, { width: THUMB, height: THUMB }, false, `customer-photo-image-${i}`)}
            </Pressable>
          ) : (
            <View key={p.fileId} testID={`customer-photo-closed-${i}`} accessible accessibilityRole="image" accessibilityLabel={`${t('fieldScreens.customer.photoClosed', { n: i + 1, name, when: p.createdAt ? formatDateTime(p.createdAt, i18n.language) : '' })} ${t(`errors.field.${PHOTO_CLOSED}`)}`} style={{ width: THUMB, height: THUMB, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="lock" size={28} color={theme.textMuted} />
            </View>
          )))}
        </View>
      ) : null}
      {photos.some((p) => !isOpen(p)) ? <Body muted testID="customer-photos-closed">{t(`errors.field.${PHOTO_CLOSED}`)}</Body> : null}
      {!q.online ? (
        <Body muted testID="customer-photos-offline">{t('fieldScreens.customer.photosOffline')}</Body>
      ) : q.loading && !q.photos ? (
        <Loading />
      ) : q.error && !missing ? (
        <View style={{ gap: spacing.sm }}>
          <Body testID="customer-photos-error">{errorText(q.error)}</Body>
          <Button testID="customer-photos-retry" variant="secondary" icon="sync" title={t('common.retry')} onPress={refreshLinks} />
        </View>
      ) : !photos.length && !waiting.length ? (
        <Body muted testID="customer-photos-empty">{t('fieldScreens.customer.photosNone')}</Body>
      ) : null}
      {open ? (
        <Sheet visible testID="customer-photo-view" title={name} closeLabel={t('common.close')} onClose={() => setOpenId(null)} footer={<Body muted>{open.createdAt ? formatDateTime(open.createdAt, i18n.language) : ''}</Body>}>
          <View accessible accessibilityRole="image" accessibilityLabel={a11y(open, photos.indexOf(open) + 1)}>
            {picture(open, { width: '100%', height: 420 }, true, 'customer-photo-large')}
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

const KIND_ICON: Record<string, IconName> = { VISIT: 'visit', TASK: 'task', NOTE: 'note', ISSUE: 'warning', VERIFICATION: 'shield' };
const LISTS = [MASTER_LIST.visitPurpose] as const;

export function CustomerActivity({ customerId }: { customerId: string }) {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const allowed = useApp((s) => canViewCustomerActivity(s.bootstrap));
  const boot = useApp((s) => s.bootstrap);
  const online = useApp((s) => s.online);
  const masters = useMasters(useMemo(() => [...LISTS], []));
  const q = useCachedRead(() => actions.customerTimeline(customerId), [customerId, allowed]);
  const [more, setMore] = useState<{ base: number | null; items: CustomerTimelineItem[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  // Older pages belong to the first page they were read after.
  const older = more && more.base === q.fetchedAt ? more : null;
  const items = [...(q.data?.items ?? []), ...(older?.items ?? [])];
  const next = older ? older.next : (q.data?.nextCursor ?? null);
  const visitIds = items.filter((x) => x.kind === 'VISIT').map((x) => x.refId);
  const onPhone = useLocalQuery(() => repos.visits.existing(visitIds), [visitIds.join('|')]);
  if (!allowed) return null;

  const loadMore = async () => {
    if (!next) return;
    setBusy(true);
    setMoreError(null);
    try {
      const page = await actions.moreCustomerTimeline(customerId, next);
      setMore({ base: q.fetchedAt, items: [...(older?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (e) {
      setMoreError(e);
    } finally {
      setBusy(false);
    }
  };
  const kindText = (kind: string) => t(`fieldScreens.customer.kind.${kind}`, { defaultValue: t('fieldScreens.customer.kind.OTHER') });
  /** Codes become their label (purpose master, workflow state, check result); a code without one is never shown. */
  const titleOf = (x: CustomerTimelineItem): string | null => {
    if (x.kind === 'VERIFICATION') return t(`fieldScreens.customer.check.${x.title}`, { defaultValue: '' }) || null;
    if (x.kind !== 'VISIT') return x.title || null;
    const purpose = masters.labelOf(MASTER_LIST.visitPurpose, x.title);
    // The server sends a code here (purpose, else status): the status is the pill, an unknown code is left out.
    return purpose && purpose !== x.title ? purpose : null;
  };
  const statusOf = (x: CustomerTimelineItem) => {
    if (!x.statusCode) return null;
    const task = boot?.workflows?.task;
    const st = x.kind === 'VISIT' ? visitStateNamed(boot, x.statusCode) : x.kind === 'TASK' && task ? stateOf(task, x.statusCode) : null;
    return st ? { text: label(st.labels, i18n.language, ''), st } : null;
  };

  return (
    <View testID="customer-activity" style={{ gap: spacing.sm }}>
      <SectionLabel text={t('fieldScreens.customer.activity')} />
      <AsOfNotice testID="customer-activity-as-of" fetchedAt={q.fetchedAt} error={q.error} />
      {q.loading && !q.data ? (
        <Loading variant="list" count={2} />
      ) : !q.data && !online ? (
        <Body muted testID="customer-activity-offline">{t('fieldScreens.customer.activityOffline')}</Body>
      ) : !q.data && isNoAccess(q.error) ? (
        <Body muted testID="customer-activity-hidden">{t('fieldScreens.customer.activityHidden')}</Body>
      ) : !q.data ? (
        <>
          <Body testID="customer-activity-error">{errorText(q.error)}</Body>
          <Button testID="customer-activity-retry" variant="secondary" icon="sync" title={t('common.retry')} onPress={() => void q.reload()} />
        </>
      ) : !items.length ? (
        <Body muted testID="customer-activity-empty">{t('fieldScreens.customer.activityNone')}</Body>
      ) : null}
      {items.map((x, i) => {
        const title = titleOf(x);
        const status = statusOf(x);
        const when = x.dateOnly ? formatDate(x.date ?? x.at.slice(0, 10), i18n.language) : formatDateTime(x.at, i18n.language);
        const canOpen = x.kind === 'VISIT' && !!onPhone.data?.has(x.refId);
        return (
          <Card key={`${x.kind}:${x.refId}:${x.at}`} testID={`customer-activity-${i}`} onPress={canOpen ? () => router.push(`/(app)/visit/${x.refId}`) : undefined} accessibilityLabel={[kindText(x.kind), title, status?.text, x.actorName, when].filter(Boolean).join(', ')}>
            <Row style={{ flexWrap: 'wrap' }}>
              <Icon name={KIND_ICON[x.kind] ?? 'info'} size={18} />
              <Body style={{ flex: 1, fontWeight: '700' }}>{kindText(x.kind)}</Body>
              {status ? <StatusPill code={x.statusCode!} labels={status.st.labels} category={status.st.category} /> : null}
            </Row>
            {title ? <Body>{title}</Body> : null}
            <Body muted>{[x.actorName, when].filter(Boolean).join(' · ')}</Body>
          </Card>
        );
      })}
      {moreError ? <Body testID="customer-activity-more-error">{errorText(moreError)}</Body> : null}
      {next && items.length ? <Button testID="customer-activity-more" variant="secondary" title={t('fieldScreens.customer.activityMore')} loading={busy} disabled={!online} onPress={() => void loadMore()} /> : null}
    </View>
  );
}
