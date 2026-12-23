import { useMemo, useRef, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../core/app';
import { canFillForms } from '../../core/authz';
import type { LocalSyncInfo } from '../../core/fieldwork/views';
import type { MySubmission, SubmissionRow } from '../../core/mine/reads';
import type { PublishedFormView } from '../../core/records/reads';
import { formatDate, formatDateTime, formatTime, keepTogether } from '../../i18n';
import { BODY_LINE_HEIGHT, Body, Button, Card, Empty, ErrorView, IconChip, Loading, Pill, Row, Screen, ScreenHeader } from '../../ui/components';
import { AsOfNotice, RecordSyncState, useCachedRead } from '../../ui/fieldwork';
import { parseSchema, useSchemaMasters } from '../../ui/forms/formSession';
import { FormRenderer } from '../../ui/forms/FormRenderer';
import { pickLabel } from '../../ui/forms/formText';
import { Sheet } from '../../ui/forms/pickers';
import { useErrorText, useLocalQuery } from '../../ui/hooks';
import { ModuleGate } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { font, spacing, useTheme } from '../../ui/theme';

/**
 * My submissions (PHASE10 §11.9.3): the forms I sent, newest first, with the ones still on this phone (waiting, refused)
 * in the same list. The first page is kept for offline; a tap shows the answers with the form's own labels.
 */
export default function FormSubmissionsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canFillForms(s.bootstrap));
  return (
    <ModuleGate module="dynamic_entities">
      <AllowedGate allowed={allowed} title={t('fieldScreens.forms.mine')}>
        <Submissions />
      </AllowedGate>
    </ModuleGate>
  );
}

type Item = SubmissionRow<LocalSyncInfo>;

function Submissions() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const q = useCachedRead(() => actions.mySubmissions(), []);
  const [more, setMore] = useState<{ base: number | null; items: MySubmission[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [open, setOpen] = useState<Item | null>(null);
  // Older pages belong to the first page they were read after.
  const older = more && more.base === q.fetchedAt ? more : null;
  const server = useMemo(() => [...(q.data?.items ?? []), ...(older?.items ?? [])], [q.data, older]);
  const next = older ? older.next : (q.data?.nextCursor ?? null);
  // Review 2 no. 22: one look per form and list read. A form the phone does not have is asked from the server, and without
  // this every change of local data asked again.
  const formsOf = useRef<{ at: number | null; forms: Map<string, PublishedFormView | null> }>({ at: null, forms: new Map() });
  const rows = useLocalQuery(async () => {
    const list = await actions.submissionRows(server);
    const forms: Record<string, PublishedFormView | null> = {};
    if (formsOf.current.at !== q.fetchedAt) formsOf.current = { at: q.fetchedAt, forms: new Map() };
    const known = formsOf.current.forms;
    for (const key of new Set(list.map((x) => x.item.formKey))) {
      if (!known.has(key)) {
        const form = await actions.formFor(key).catch(() => null);
        if (form || useApp.getState().online) known.set(key, form); // offline: not looked up yet
      }
      forms[key] = known.get(key) ?? null;
    }
    // Simulator part 2: each one names its {{customer}} — from this phone, so it works offline too.
    const customers: Record<string, string> = {};
    for (const cid of new Set(list.map((x) => x.item.customerId).filter((x): x is string => !!x))) {
      const c = await repos.customers.get(cid).catch(() => null);
      if (c) customers[cid] = c.name;
    }
    return { list, forms, customers };
  }, [server.map((s) => s.id).join('|'), q.fetchedAt]);

  const nameOf = (s: MySubmission) =>
    (s.formLabels ? pickLabel(s.formLabels, i18n.language) : '') || (rows.data?.forms[s.formKey] ? pickLabel(rows.data.forms[s.formKey]!.labels, i18n.language) : '') || t('fieldScreens.forms.unknownForm');
  const loadMore = async () => {
    if (!next) return;
    setBusy(true);
    setMoreError(null);
    try {
      const page = await actions.moreSubmissions(next);
      setMore({ base: q.fetchedAt, items: [...(older?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (e) {
      setMoreError(e);
    } finally {
      setBusy(false);
    }
  };

  const list = rows.data?.list ?? [];
  let body;
  if ((rows.loading && !rows.data) || (q.loading && !q.data && !list.length)) body = <Loading variant="list" />;
  else if (rows.error && !rows.data) body = <ErrorView message={t('common.loadFailed')} onRetry={rows.reload} />;
  else if (!list.length && !q.data && online) body = <ErrorView message={errorText(q.error)} onRetry={() => void q.reload()} />;
  else {
    body = (
      <FlatList
        testID="submissions-list"
        data={list}
        keyExtractor={(x) => x.item.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={q.loading && !!q.data} enabled={online} onRefresh={() => void q.reload()} tintColor={theme.primary} colors={[theme.primary]} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm }}>
            <AsOfNotice testID="submissions-as-of" fetchedAt={q.fetchedAt} error={q.error} />
            {!q.data ? <Body muted testID="submissions-phone-only">{online ? errorText(q.error) : t('fieldScreens.forms.phoneOnly')}</Body> : null}
          </View>
        }
        ListEmptyComponent={online || q.data ? <Empty icon="document" message={t('fieldScreens.forms.none')} /> : undefined}
        ListFooterComponent={
          next ? (
            <View style={{ gap: spacing.sm }}>
              {moreError ? <Body testID="submissions-more-error">{errorText(moreError)}</Body> : null}
              <Button testID="submissions-more" variant="secondary" title={t('fieldScreens.forms.more')} loading={busy} disabled={!online} onPress={() => void loadMore()} />
            </View>
          ) : undefined
        }
        renderItem={({ item: x }) => {
          const name = nameOf(x.item);
          const when = x.item.createdAt ? formatDateTime(x.item.createdAt, i18n.language) : '';
          const state = x.sync?.status ? t(`status.${x.sync.status}`) : t('fieldScreens.forms.sent');
          const customer = (x.item.customerId ? rows.data?.customers[x.item.customerId] : undefined) || x.item.customerName || null;
          // Simulator part 2 (xxl): the state sits under the text, so the name and date keep the card's width.
          return (
            <Card testID={`submission-${x.item.id}`} accessibilityLabel={[name, customer, when, state].filter(Boolean).join(', ')} onPress={() => setOpen(x)}>
              <Row style={{ alignItems: 'flex-start' }}>
                <IconChip name="document" tone="primary" size={40} />
                <View style={{ flex: 1, gap: spacing.xs }}>
                  <Body>{name}</Body>
                  {customer ? <Body testID={`submission-customer-${x.item.id}`}>{customer}</Body> : null}
                  {x.item.createdAt ? <When iso={x.item.createdAt} testID={`submission-when-${x.item.id}`} /> : null}
                  {x.sync?.status ? null : <View style={{ alignSelf: 'flex-start' }}><Pill tone="success" icon="check" label={state} /></View>}
                </View>
              </Row>
              <RecordSyncState sync={x.sync} testID={`submission-sync-${x.item.id}`} />
            </Card>
          );
        }}
      />
    );
  }
  return (
    <Screen testID="submissions-screen" scroll={false} padded={false} header={<ScreenHeader title={t('fieldScreens.forms.mine')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/(app)/forms'))} backTestID="submissions-back" />}>
      {body}
      {open ? <SubmissionSheet row={open} name={nameOf(open.item)} form={rows.data?.forms[open.item.formKey] ?? null} onClose={() => setOpen(null)} /> : null}
    </Screen>
  );
}

function SubmissionSheet({ row, name, form, onClose }: { row: Item; name: string; form: PublishedFormView | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const schema = useMemo(() => (form ? parseSchema(form.schema) : null), [form]);
  const masters = useSchemaMasters(schema);
  const { item } = row;
  return (
    <Sheet visible testID="submission-view" title={name} closeLabel={t('common.close')} onClose={onClose} footer={<Body muted>{item.createdAt ? formatDateTime(item.createdAt, i18n.language) : ''}</Body>}>
      <RecordSyncState sync={row.sync} testID="submission-view-sync" />
      {form && item.formVersion !== null && form.version !== item.formVersion ? <Body muted testID="submission-other-version">{t('fieldScreens.forms.otherVersion')}</Body> : null}
      {schema ? <FormRenderer schema={schema} values={item.data} masters={masters} reviewMode testIDPrefix="submission" /> : <Body testID="submission-no-form">{t('fieldScreens.forms.noForm')}</Body>}
    </Sheet>
  );
}

/**
 * Simulator round 3: the date and the time of a submission, each kept whole — at the largest text size the year broke
 * ("23/12/202" / "6"): the date shrinks to fit its line instead, the time wraps below it as one piece.
 */
function When({ iso, testID }: { iso: string; testID: string }) {
  const { i18n } = useTranslation();
  const theme = useTheme();
  const style = { fontSize: font.md, color: theme.textMuted, lineHeight: BODY_LINE_HEIGHT };
  return (
    <View testID={testID} accessible accessibilityLabel={formatDateTime(iso, i18n.language)} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.sm }}>
      <Text style={[style, { flexShrink: 1 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{formatDate(iso, i18n.language)}</Text>
      <Text style={style}>{keepTogether(formatTime(iso, i18n.language))}</Text>
    </View>
  );
}
