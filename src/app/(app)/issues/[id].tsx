import { useCallback, useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, uuid } from '../../../core/app';
import { canViewIssues } from '../../../core/authz';
import { issueTone, ISSUE_BODY_MAX, type IssueDetail } from '../../../core/issues';
import { label } from '../../../core/workflow/workflow';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionTitle, TextField } from '../../../ui/components';
import { InlineError } from '../../../ui/authComponents';
import { useErrorText } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { font, radius, spacing, useTheme } from '../../../ui/theme';

/** One issue with its replies (PHASE8 §3); reply on it. ONLINE only. */
export default function IssueRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewIssues(s.bootstrap));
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
  const [issue, setIssue] = useState<IssueDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [operationId, setOperationId] = useState(() => uuid());

  // State changes only when the answer is there (never synchronously inside the effect).
  const load = useCallback(async () => {
    if (!online || !id) return;
    await actions.issueDetail(id).then(
      (v) => {
        setIssue(v);
        setError(null);
      },
      (e: unknown) => setError(e),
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
  const header = <ScreenHeader title={issue?.title ?? t('issues.detailTitle')} onBack={goBack} backTestID="issue-back" />;
  if (!online) return <Screen testID="issue-screen" header={header}><Empty icon="offline" message={t('issues.offline')} /></Screen>;
  if (!issue && !error) return <Screen testID="issue-screen" header={header}><Loading /></Screen>;
  if (error && !issue) return <Screen testID="issue-screen" header={header}><ErrorView message={errorText(error)} onRetry={() => void refresh()} /></Screen>;
  if (!issue) return <Screen testID="issue-screen" header={header}><Loading /></Screen>;
  void loading;

  async function send() {
    if (!reply.trim()) return setErr(t('validation.required'));
    setBusy(true);
    setErr(null);
    try {
      await actions.commentIssue(issue!.id, { operationId, body: reply });
      setReply('');
      setOperationId(uuid());
      await load();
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
      footer={
        <View style={{ gap: spacing.sm }}>
          <TextField
            testID="issue-reply"
            label={t('issues.reply')}
            value={reply}
            onChangeText={(v) => {
              setReply(v);
              setOperationId(uuid());
            }}
            multiline
            maxLength={ISSUE_BODY_MAX}
          />
          <Button testID="issue-reply-send" title={t('issues.send')} loading={busy} onPress={() => void send()} />
        </View>
      }
    >
      <Card>
        <Row style={{ flexWrap: 'wrap' }}>
          <Pill tone={issueTone(issue.statusCategory)} label={status} testID="issue-status" />
        </Row>
        {issue.description ? <Body>{issue.description}</Body> : null}
        <Body muted>{[issue.owner ? t('issues.to', { name: issue.owner.name }) : null, formatDateTime(issue.createdAt, i18n.language)].filter(Boolean).join(' · ')}</Body>
      </Card>
      <SectionTitle title={t('issues.thread')} />
      {issue.comments.length ? null : <Body muted testID="issue-no-replies">{t('issues.noReplies')}</Body>}
      {issue.comments.map((c) => {
        const mine = !!me && c.author?.id === me;
        return (
          <View
            key={c.id}
            testID={`issue-comment-${c.id}`}
            accessible
            accessibilityLabel={`${c.author?.name ?? ''}: ${c.body}`}
            style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '88%', backgroundColor: mine ? theme.primaryBg : theme.surface, borderRadius: radius.md, padding: spacing.md, gap: 4 }}
          >
            <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{mine ? t('issues.you') : (c.author?.name ?? '—')}</Text>
            <Text style={{ color: theme.text, fontSize: font.md }}>{c.body}</Text>
            <Text style={{ color: theme.textMuted, fontSize: font.xs }}>{formatDateTime(c.createdAt, i18n.language)}</Text>
          </View>
        );
      })}
      <InlineError testID="issue-reply-error" message={err} />
    </Screen>
  );
}
