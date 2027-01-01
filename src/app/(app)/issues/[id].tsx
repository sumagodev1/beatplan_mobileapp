import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, uuid } from '../../../core/app';
import { canUseIssues } from '../../../core/authz';
import { issueTone, ISSUE_BODY_MAX, type IssueDetail } from '../../../core/issues';
import { label } from '../../../core/workflow/workflow';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionTitle, TextField } from '../../../ui/components';
import { InlineError } from '../../../ui/authComponents';
import { useErrorText } from '../../../ui/hooks';
import { useMasters } from '../../../ui/customers';
import { MASTER_LIST } from '../../../core/masterLists';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { Sheet } from '../../../ui/forms/pickers';
import { AllowedGate } from '../../../ui/permissionGate';
import { font, radius, spacing, useTheme } from '../../../ui/theme';

/**
 * One issue with its thread (PHASE8 §11.5): replies, status changes, escalations and reminders, oldest first; reply on
 * it, and run the workflow actions the server lists for me (seed: reopen / close a resolved issue I raised). Review M12:
 * the sticky footer holds only the reply box, Send and the reply error (visible while typing, with the keyboard open);
 * the workflow actions open from the header in a sheet with their own comment box and error. ONLINE only.
 */
export default function IssueRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseIssues(s.bootstrap));
  return (
    <ModuleGate module="beat_planning">
      <AllowedGate allowed={allowed} title={t('issues.detailTitle')}>
        <Issue />
      </AllowedGate>
    </ModuleGate>
  );
}

function Issue() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const { id } = useLocalSearchParams<{ id: string }>();
  const online = useApp((s) => s.online);
  const me = useApp((s) => s.bootstrap?.user.id);
  const masters = useMasters([MASTER_LIST.issueType]);
  const [issue, setIssue] = useState<IssueDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [operationId, setOperationId] = useState(() => uuid());
  const [actionsOpen, setActionsOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [actionErr, setActionErr] = useState<string | null>(null);

  // State changes only when the answer is there (never synchronously inside the effect).
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    if (!online || !id) return;
    await actions.issueDetail(id).then(
      (v) => {
        if (asked.current !== mine) return;
        setIssue(v);
        setError(null);
      },
      (e: unknown) => { if (asked.current === mine) setError(e); },
    );
  }, [online, id]);
  useEffect(() => {
    void load();
  }, [load]);
  const refresh = useCallback(async () => {
    setLoading(true);
    await load();
    setLoading(false);
  }, [load]);

  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const header = (
    <ScreenHeader title={issue?.title ?? t('issues.detailTitle')} onBack={goBack} backTestID="issue-back">
      {issue?.actions.length ? (
        <Button testID="issue-actions-open" variant="secondary" icon="checklist" title={t('issues.actions')} onPress={() => { setActionErr(null); setActionsOpen(true); }} />
      ) : null}
    </ScreenHeader>
  );
  if (!online) return <Screen testID="issue-screen" header={header}><Empty icon="offline" message={t('issues.offline')} /></Screen>;
  if (!issue && !error) return <Screen testID="issue-screen" header={header}><Loading /></Screen>;
  if (error && !issue) return <Screen testID="issue-screen" header={header}><ErrorView message={errorText(error)} onRetry={() => void refresh()} /></Screen>;
  if (!issue) return <Screen testID="issue-screen" header={header}><Loading /></Screen>;
  void loading;

  async function runAction(action: string, reasonRequired: boolean) {
    if (reasonRequired && !comment.trim()) return setActionErr(t('issues.reasonNeeded'));
    setBusy(true);
    setActionErr(null);
    try {
      const next = await actions.issueTransition(issue!.id, { action, version: issue!.version, comment: comment.trim() || null });
      setIssue(next);
      setComment('');
      setActionsOpen(false);
    } catch (x) {
      setActionErr(errorText(x));
      void load();
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!reply.trim()) return setErr(t('validation.required'));
    setBusy(true);
    setErr(null);
    try {
      setIssue(await actions.commentIssue(issue!.id, { operationId, body: reply }));
      setReply('');
      setOperationId(uuid());
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  const status = label(issue.statusLabels ?? undefined, i18n.language, issue.status);
  return (
    <Screen
      testID="issue-screen"
      header={header}
      // §11.9 canComment: only the raiser, the owner or a responder may reply; others read the thread.
      footer={!issue.canComment ? undefined :
        <View style={{ gap: spacing.xs }}>
          <InlineError testID="issue-reply-error" message={err} />
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <TextField
                testID="issue-reply"
                label={t('issues.reply')}
                value={reply}
                onChangeText={(v) => {
                  setReply(v);
                  setErr(null);
                  setOperationId(uuid());
                }}
                multiline
                maxLength={ISSUE_BODY_MAX}
                style={{ minHeight: 44, maxHeight: 120, paddingTop: spacing.sm }}
              />
            </View>
            <Button testID="issue-reply-send" title={t('issues.send')} loading={busy} onPress={() => void send()} />
          </View>
        </View>
      }
    >
      <Card>
        <Row style={{ flexWrap: 'wrap' }}>
          <Pill tone={issueTone(issue.statusCategory)} label={status} testID="issue-status" />
          {issue.typeCode ? <Pill label={masters.labelOf(MASTER_LIST.issueType, issue.typeCode) ?? issue.typeCode} testID="issue-type" /> : null}
          {issue.overdue ? <Pill tone="danger" label={t('issues.overdue')} testID="issue-overdue" /> : null}
        </Row>
        {issue.description ? <Body>{issue.description}</Body> : null}
        {/* Routed to me: who raised it + "To you" (never my own name); raised by me: "To {owner}" (simulator run). */}
        <Body muted testID="issue-direction">
          {[
            issue.owner?.id === me && issue.raisedBy?.id !== me ? t('issues.from', { name: issue.raisedBy?.name || t('issues.system') }) : null,
            issue.owner ? (issue.owner.id === me ? t('issues.toYou') : t('issues.to', { name: issue.owner.name })) : null,
            formatDateTime(issue.createdAt, i18n.language),
          ].filter(Boolean).join(' · ')}
        </Body>
      </Card>
      <SectionTitle title={t('issues.thread')} />
      {issue.comments.some((c) => c.kind === 'COMMENT') ? null : <Body muted testID="issue-no-replies">{t('issues.noReplies')}</Body>}
      {issue.comments.map((c) => {
        // Status changes, escalations and reminders are thread events (author null = the system), not chat bubbles.
        if (c.kind !== 'COMMENT') {
          const who = c.author?.name || t('issues.system');
          const what = c.kind === 'TRANSITION' ? t('issues.event.TRANSITION', { name: who }) : t(`issues.event.${c.kind}`, { name: who });
          return (
            <View key={c.id} testID={`issue-event-${c.id}`} accessible accessibilityLabel={[what, c.body].filter(Boolean).join(': ')} style={{ alignSelf: 'center', maxWidth: '92%', gap: 2, paddingVertical: spacing.xs }}>
              <Text style={{ color: theme.textMuted, fontSize: font.xs, textAlign: 'center' }}>{`${what} · ${formatDateTime(c.createdAt, i18n.language)}`}</Text>
              {c.body ? <Text style={{ color: theme.text, fontSize: font.sm, textAlign: 'center' }}>{c.body}</Text> : null}
            </View>
          );
        }
        const mine = !!me && c.author?.id === me;
        return (
          <View
            key={c.id}
            testID={`issue-comment-${c.id}`}
            accessible
            accessibilityLabel={`${c.author?.name ?? ''}: ${c.body}`}
            style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '88%', backgroundColor: mine ? theme.primaryBg : theme.surface, borderRadius: radius.md, padding: spacing.md, gap: 4 }}
          >
            <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{mine ? t('issues.you') : (c.author?.name ?? t('issues.system'))}</Text>
            <Text style={{ color: theme.text, fontSize: font.md }}>{c.body}</Text>
            <Text style={{ color: theme.textMuted, fontSize: font.xs }}>{formatDateTime(c.createdAt, i18n.language)}</Text>
          </View>
        );
      })}
      <Sheet
        visible={actionsOpen}
        title={t('issues.actions')}
        onClose={() => setActionsOpen(false)}
        testID="issue-actions"
        footer={issue.actions.map((a) => (
          <Button
            key={a.action}
            testID={`issue-action-${a.action}`}
            variant="secondary"
            title={label(a.labels ?? undefined, i18n.language, a.action)}
            disabled={busy}
            onPress={() => void runAction(a.action, a.reasonRequired)}
            style={{ flexGrow: 1 }}
          />
        ))}
      >
        <TextField testID="issue-action-comment" label={t('issues.actionComment')} value={comment} onChangeText={(v) => { setComment(v); setActionErr(null); }} multiline maxLength={ISSUE_BODY_MAX} />
        <InlineError testID="issue-action-error" message={actionErr} />
      </Sheet>
    </Screen>
  );
}
