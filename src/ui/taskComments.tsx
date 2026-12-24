/**
 * PHASE10 §11.9.3 — the comment thread of a task on the assignee's screen, and the comments still on this phone in the
 * Sync centre. The thread is the server's (last copy offline); a new comment is saved first and sent with the sync.
 */
import { useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { Alert, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../core/app';
import { ApiError, toErrorCode } from '../core/api/types';
import { commentsOf, phoneComments, waitsBehindUnconfirmed, type QueuedComment } from '../core/mine/reads';
import { formatDateTime } from '../i18n';
import { Body, Button, Card, Loading, Pill, Row, SectionLabel, TextField } from './components';
import { AsOfNotice, useCachedRead } from './fieldwork';
import { useErrorText, useLocalQuery } from './hooks';
import { spacing } from './theme';

const MAX_LENGTH = 2000;

export function TaskComments({ taskId, lastComment }: { taskId: string; lastComment: string | null }) {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const thread = useCachedRead(() => actions.taskThread(taskId), [taskId]);
  const queue = useLocalQuery(() => actions.queuedComments(taskId), [taskId]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // A comment reached the server: read the thread again, so it shows with what others wrote meanwhile.
  const sent = (queue.data ?? []).filter((c) => c.state === 'SENT').map((c) => c.id).join('|');
  const { reload } = thread;
  const seen = useRef('');
  useEffect(() => {
    if (sent && sent !== seen.current && online) void reload();
    seen.current = sent;
  }, [sent, online, reload]);

  const comments = commentsOf(thread.data?.history ?? []);
  const mine = phoneComments(queue.data ?? [], thread.fetchedAt);
  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await actions.addTaskComment(taskId, text);
      setText('');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View testID="task-comments" style={{ gap: spacing.sm }}>
      <SectionLabel text={t('fieldScreens.tasks.comments')} />
      <AsOfNotice testID="task-comments-as-of" fetchedAt={thread.fetchedAt} error={thread.error} />
      {!thread.data && lastComment ? (
        <Card testID="task-last-comment">
          <Body muted>{t('tasks.lastComment')}</Body>
          <Body>{lastComment}</Body>
        </Card>
      ) : null}
      {thread.loading && !thread.data ? (
        <Loading />
      ) : !thread.data && !online ? (
        <Body muted testID="task-comments-offline">{t('fieldScreens.tasks.commentsOffline')}</Body>
      ) : !thread.data ? (
        <>
          <Body testID="task-comments-error">{errorText(thread.error)}</Body>
          <Button testID="task-comments-retry" variant="secondary" icon="sync" title={t('common.retry')} onPress={() => void reload()} />
        </>
      ) : !comments.length && !mine.length ? (
        <Body muted testID="task-comments-empty">{t('fieldScreens.tasks.commentsNone')}</Body>
      ) : null}
      {comments.map((c) => (
        <Card key={c.id} testID={`task-comment-${c.id}`}>
          <Body>{c.body}</Body>
          <Body muted>{[c.actorName, c.at ? formatDateTime(c.at, i18n.language) : null].filter(Boolean).join(' · ')}</Body>
        </Card>
      ))}
      {mine.map((c) => <PhoneComment key={c.id} c={c} behind={waitsBehindUnconfirmed(queue.data ?? [], c)} />)}
      <TextField testID="task-comment-input" label={t('fieldScreens.tasks.addComment')} multiline maxLength={MAX_LENGTH} value={text} onChangeText={setText} />
      {error ? <Body testID="task-comment-error">{errorText(error)}</Body> : null}
      {!online ? <Body muted testID="task-comment-later">{t('tasks.queuedNote')}</Body> : null}
      <Button testID="task-comment-send" variant="secondary" icon="chat" title={t('fieldScreens.tasks.send')} loading={busy} disabled={!text.trim()} onPress={() => void add()} />
    </View>
  );
}

function PhoneComment({ c, behind }: { c: QueuedComment; behind: boolean }) {
  const { i18n } = useTranslation();
  return (
    <Card testID={`task-comment-${c.id}`}>
      <Body>{c.body}</Body>
      <Row style={{ flexWrap: 'wrap' }}>
        <CommentState c={c} />
        <Body muted>{formatDateTime(c.createdAt, i18n.language)}</Body>
      </Row>
      <WaitsBehind c={c} behind={behind} />
      <CommentActions c={c} />
    </Card>
  );
}

function CommentState({ c }: { c: QueuedComment }) {
  const { t } = useTranslation();
  if (c.state === 'SENT') return <Pill testID={`task-comment-state-${c.id}`} tone="success" icon="check" label={t('fieldScreens.tasks.sent')} />;
  if (c.state === 'UNCONFIRMED') return <Pill testID={`task-comment-state-${c.id}`} tone="warning" icon="warning" label={t('sync.unconfirmed.title')} />;
  const failed = c.state === 'FAILED';
  return <Pill testID={`task-comment-state-${c.id}`} tone={failed ? 'danger' : 'info'} icon={failed ? 'warning' : 'pending'} label={t(failed ? 'status.FAILED' : 'status.QUEUED')} />;
}

/** Round 5 (5): why a later comment of the task does not go. */
function WaitsBehind({ c, behind }: { c: QueuedComment; behind: boolean }) {
  const { t } = useTranslation();
  return behind ? <Body muted testID={`task-comment-waits-${c.id}`}>{t('sync.unconfirmed.waitsBehind')}</Body> : null;
}

/**
 * Round 5 (5): removing asks once more — if the server does not have the comment, its text is gone for good.
 */
function confirmRemove(t: (k: string) => string, id: string) {
  Alert.alert(t('sync.unconfirmed.removeTitle'), t('sync.unconfirmed.removeComment'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('sync.discard'), style: 'destructive', onPress: () => void actions.discardTaskComment(id) },
  ]);
}

/** A refused comment: why, try again, or remove it. One that could not be confirmed: the person decides (review 9). */
function CommentActions({ c }: { c: QueuedComment }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  if (c.state === 'UNCONFIRMED') {
    return (
      <View style={{ gap: spacing.sm }}>
        <Body testID={`task-comment-unconfirmed-${c.id}`}>{t('sync.unconfirmed.comment')}</Body>
        <Row style={{ flexWrap: 'wrap' }}>
          <Button testID={`task-comment-resend-${c.id}`} variant="secondary" title={t('sync.unconfirmed.sendAgain')} onPress={() => void actions.retryTaskComment(c.id)} />
          <Button testID={`task-comment-discard-${c.id}`} variant="ghost" title={t('sync.discard')} onPress={() => confirmRemove(t, c.id)} />
        </Row>
      </View>
    );
  }
  if (c.state !== 'FAILED') return null;
  return (
    <View style={{ gap: spacing.sm }}>
      <Body testID={`task-comment-reason-${c.id}`}>{errorText(new ApiError(toErrorCode(c.errorCode), '', false, c.errorDetails ?? undefined))}</Body>
      <Row style={{ flexWrap: 'wrap' }}>
        <Button testID={`task-comment-retry-${c.id}`} variant="secondary" title={t('common.retry')} onPress={() => void actions.retryTaskComment(c.id)} />
        <Button testID={`task-comment-discard-${c.id}`} variant="ghost" title={t('sync.discard')} onPress={() => confirmRemove(t, c.id)} />
      </Row>
    </View>
  );
}

/** Sync centre: comments not on the server yet; each opens its task. */
export function WaitingComments({ comments }: { comments: readonly QueuedComment[] }) {
  const { t } = useTranslation();
  const titles = useLocalQuery(async () => {
    const out: Record<string, string> = {};
    for (const id of new Set(comments.map((c) => c.taskId))) {
      const title = (await repos.fieldRecords.get('task', id))?.record.title;
      if (typeof title === 'string') out[id] = title;
    }
    return out;
  }, [comments.map((c) => c.taskId).join('|')]);
  if (!comments.length) return null;
  return (
    <Card testID="sync-comments">
      <Body style={{ fontWeight: '700' }}>{t('fieldScreens.tasks.unsent', { count: comments.length })}</Body>
      {comments.map((c) => (
        <View key={c.id} testID={`sync-comment-${c.id}`} style={{ gap: spacing.xs }}>
          <Row style={{ flexWrap: 'wrap' }}>
            <CommentState c={c} />
            <Body style={{ flex: 1 }}>{titles.data?.[c.taskId] ?? t('tasks.untitled')}</Body>
          </Row>
          <Body muted>{c.body.length > 120 ? `${c.body.slice(0, 120)}…` : c.body}</Body>
          <WaitsBehind c={c} behind={waitsBehindUnconfirmed(comments, c)} />
          <CommentActions c={c} />
          <Button testID={`sync-comment-open-${c.id}`} variant="ghost" title={t('fieldScreens.tasks.open')} onPress={() => router.push({ pathname: '/(app)/tasks/[id]', params: { id: c.taskId } })} />
        </View>
      ))}
    </Card>
  );
}
