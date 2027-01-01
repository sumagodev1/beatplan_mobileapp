import { useCallback, useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, uuid } from '../../../core/app';
import { canUseIssues } from '../../../core/authz';
import { ISSUE_BOXES, issueTone, ISSUE_BODY_MAX, ISSUE_TITLE_MAX, mergeIssuePages, newIssueErrors, summaryOfIssue, type IssueBox, type IssueSummary } from '../../../core/issues';
import { MASTER_LIST } from '../../../core/masterLists';
import { label } from '../../../core/workflow/workflow';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, TextField } from '../../../ui/components';
import { InlineError } from '../../../ui/authComponents';
import { useErrorText } from '../../../ui/hooks';
import { useMasters } from '../../../ui/customers';
import { Sheet } from '../../../ui/forms/pickers';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Issues (PHASE8 §11.5): issues I raised and issues routed to me (escalations, a manager on the phone) — boxes All /
 * Raised by me / With me (`GET /mobile/issues?box=all|raised|assigned&page&pageSize`, review M13), paged with load-more. Raising one sends it to
 * my reporting manager (the server routes it); an optional type from master `issue_type`. ONLINE only; offline shows a
 * clear state and nothing is queued. Gate `mobile.issues`.
 */
export default function IssuesRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseIssues(s.bootstrap));
  return (
    <ModuleGate module="beat_planning">
      <AllowedGate allowed={allowed} title={t('issues.title')}>
        <Issues />
      </AllowedGate>
    </ModuleGate>
  );
}

function Issues() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const mayCreate = useApp((s) => canUseIssues(s.bootstrap));
  const me = useApp((s) => s.bootstrap?.user.id);
  const [box, setBox] = useState<IssueBox>('all');
  const [list, setList] = useState<{ box: IssueBox; items: IssueSummary[]; page: number; hasMore: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [composing, setComposing] = useState(false);
  const items = list?.box === box ? list.items : null;

  // First page of the box. State changes only when the answer is there (never synchronously inside the effect).
  // An answer overtaken by a newer question (another box) changes nothing.
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    if (!online) return;
    await actions.myIssues(box, 1).then(
      (p) => {
        if (asked.current !== mine) return;
        setList({ box, items: p.items, page: p.page, hasMore: p.hasMore });
        setError(null);
        setMoreError(null);
      },
      (e: unknown) => { if (asked.current === mine) setError(e); },
    );
  }, [online, box]);
  useEffect(() => {
    void load();
  }, [load]);
  const refresh = useCallback(async () => {
    setLoading(true);
    await load();
    setLoading(false);
  }, [load]);
  const loadMore = useCallback(async () => {
    if (!list || list.box !== box || !list.hasMore || moreBusy || !online) return;
    setMoreBusy(true);
    try {
      const p = await actions.myIssues(box, list.page + 1);
      setList((cur) => (cur && cur.box === box ? { box, items: mergeIssuePages(cur.items, p.items), page: p.page, hasMore: p.hasMore } : cur));
      setMoreError(null);
    } catch (e) {
      setMoreError(e);
    } finally {
      setMoreBusy(false);
    }
  }, [list, box, moreBusy, online]);

  // Raised by me → "To {owner}"; routed to me → "From {raiser}" (escalations by the system have no raiser).
  const direction = (i: IssueSummary) =>
    i.owner?.id === me && i.raisedBy?.id !== me ? t('issues.from', { name: i.raisedBy?.name || t('issues.system') }) : i.owner ? t('issues.to', { name: i.owner.name }) : null;
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const header = (
    <ScreenHeader title={t('issues.title')} onBack={goBack} backTestID="issues-back">
      {mayCreate ? <Button testID="issue-new" icon="add" title={t('issues.raise')} disabled={!online} onPress={() => setComposing(true)} /> : null}
    </ScreenHeader>
  );

  let body;
  if (!online) body = <Empty icon="offline" message={t('issues.offline')} />;
  else if (!items && !error) body = <Loading variant="list" />;
  else if (error && !items) body = <ErrorView message={errorText(error)} onRetry={() => void refresh()} />;
  else {
    body = (
      <FlatList
        data={items ?? []}
        keyExtractor={(i) => i.id}
        onEndReachedThreshold={0.5}
        onEndReached={() => void loadMore()}
        ListFooterComponent={
          moreError ? <ErrorView message={errorText(moreError)} onRetry={() => void loadMore()} />
          : list?.hasMore ? <Button testID="issues-more" variant="secondary" title={t('issues.loadMore')} loading={moreBusy} onPress={() => void loadMore()} />
          : undefined
        }
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={theme.primary} colors={[theme.primary]} />}
        ListEmptyComponent={<Empty icon="issue" message={t(`issues.emptyBox.${box}`)} />}
        renderItem={({ item }) => {
          const status = label(item.statusLabels ?? undefined, i18n.language, item.status);
          return (
            <Card testID={`issue-${item.id}`} onPress={() => router.push({ pathname: '/(app)/issues/[id]', params: { id: item.id } })} accessibilityLabel={[item.title, status, t('issues.replies', { count: item.commentCount })].join(', ')}>
              <Body style={{ fontWeight: '700' }}>{item.title}</Body>
              <Row style={{ flexWrap: 'wrap' }}>
                <Pill tone={issueTone(item.statusCategory)} label={status} />
                {item.overdue ? <Pill tone="danger" label={t('issues.overdue')} /> : null}
                <Pill icon="chat" label={t('issues.replies', { count: item.commentCount })} />
              </Row>
              <Body muted>{[direction(item), formatDateTime(item.updatedAt || item.createdAt, i18n.language)].filter(Boolean).join(' · ')}</Body>
            </Card>
          );
        }}
      />
    );
  }

  return (
    <Screen testID="issues-screen" scroll={false} padded={false} header={header}>
      {online ? (
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md }}>
          <Choice
            hideLabel
            label={t('issues.box.label')}
            testIDPrefix="issues-box"
            value={box}
            onChange={(v) => setBox(v as IssueBox)}
            options={ISSUE_BOXES.map((b) => ({ value: b, label: t(`issues.box.${b}`) }))}
          />
        </View>
      ) : null}
      {body}
      <NewIssueSheet
        visible={composing}
        onClose={() => setComposing(false)}
        onCreated={(issue) => {
          setComposing(false);
          setList((cur) => (cur && cur.box !== 'assigned' ? { ...cur, items: [summaryOfIssue(issue), ...cur.items.filter((i) => i.id !== issue.id)] } : cur));
        }}
      />
    </Screen>
  );
}

function NewIssueSheet({ visible, onClose, onCreated }: { visible: boolean; onClose: () => void; onCreated: (i: Parameters<typeof summaryOfIssue>[0]) => void }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  // Optional type from master `issue_type` (tenant data, offline list).
  const [typeCode, setTypeCode] = useState<string | null>(null);
  const masters = useMasters([MASTER_LIST.issueType]);
  const typeOptions = masters.options(MASTER_LIST.issueType);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // One operationId per draft (retry after a lost answer = replay, never a second issue); a new draft gets a new one.
  const [operationId, setOperationId] = useState(() => uuid());

  async function submit() {
    const e = newIssueErrors({ title, description });
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setErr(null);
    try {
      const issue = await actions.createIssue({ operationId, title, description: description || null, typeCode });
      setTitle('');
      setDescription('');
      setTypeCode(null);
      setOperationId(uuid());
      onCreated(issue);
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  const change = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    setOperationId(uuid());
  };

  return (
    <Sheet
      visible={visible}
      title={t('issues.raiseTitle')}
      onClose={onClose}
      testID="issue-form"
      footer={<Button testID="issue-submit" title={t('issues.send')} loading={busy} disabled={!online} onPress={() => void submit()} style={{ flexGrow: 1 }} />}
    >
      <Body muted>{t('issues.routedToManager')}</Body>
      {typeOptions.length ? (
        <Choice
          label={t('issues.type')}
          testIDPrefix="issue-type"
          value={typeCode}
          onChange={(v) => {
            setTypeCode(v);
            setOperationId(uuid());
          }}
          options={typeOptions}
        />
      ) : null}
      <TextField testID="issue-title" label={t('issues.titleField')} value={title} onChangeText={change(setTitle)} maxLength={ISSUE_TITLE_MAX} error={errors.title ? t(errors.title, { max: ISSUE_TITLE_MAX }) : null} />
      <TextField
        testID="issue-description"
        label={t('issues.description')}
        value={description}
        onChangeText={change(setDescription)}
        multiline
        maxLength={ISSUE_BODY_MAX}
        error={errors.description ? t(errors.description, { max: ISSUE_BODY_MAX }) : null}
      />
      {!online ? <Body muted>{t('issues.offline')}</Body> : null}
      <InlineError testID="issue-error" message={err} />
    </Sheet>
  );
}
