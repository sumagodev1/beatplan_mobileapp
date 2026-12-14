import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { actions, engine, useApp } from '../../../core/app';
import type { OutboxOperation } from '../../../core/sync/types';
import { Body, Button, Card, Empty, Pill, Row, Screen, SyncBadge, Title } from '../../../ui/components';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { ApiError, toErrorCode } from '../../../core/api/types';

/** Sync centre: queue, failures (retry) and Conflict Manager. Nothing is ever silently dropped. */
export default function SyncCentre() {
  const { t, i18n } = useTranslation();
  const { online, syncing, lastSyncAt } = useApp();
  const errorText = useErrorText();
  const [tab, setTab] = useState<'queue' | 'conflicts' | 'failed'>('queue');
  const { data } = useLocalQuery(() => engine.listOperations());
  const ops = data ?? [];
  const lists = {
    queue: ops.filter((o) => o.status === 'QUEUED' || o.status === 'SYNCING'),
    conflicts: ops.filter((o) => o.status === 'CONFLICT'),
    failed: ops.filter((o) => o.status === 'FAILED' || o.status === 'BLOCKED_BY_POLICY'),
  };
  const shown = lists[tab];
  // Derived from the same list shown below so the summary and the list can never disagree.
  const allSynced = !syncing && data !== null && lists.queue.length + lists.conflicts.length + lists.failed.length === 0;

  return (
    <Screen testID="sync-screen">
      <Title>{t('sync.title')}</Title>
      <Body muted>{lastSyncAt ? t('sync.lastSync', { time: new Date(lastSyncAt).toLocaleString(i18n.language) }) : t('sync.never')}</Body>
      <Button testID="sync-now" title={syncing ? t('sync.syncing') : t('sync.syncNow')} loading={syncing} disabled={!online} onPress={() => actions.syncNow(true)} />
      {allSynced ? <Body testID="all-synced">✓ {t('sync.allSynced')}</Body> : null}
      <Row>
        {(['queue', 'conflicts', 'failed'] as const).map((k) => (
          <Button
            key={k}
            testID={`sync-tab-${k}`}
            title={`${t(`sync.${k}`)} (${lists[k].length})`}
            variant={tab === k ? 'primary' : 'secondary'}
            onPress={() => setTab(k)}
            style={{ flex: 1, paddingHorizontal: 4 }}
          />
        ))}
      </Row>
      {shown.length === 0 ? <Empty message={t('sync.allSynced')} /> : null}
      {shown.map((op) => (
        <OpCard key={op.operationId} op={op} errorText={(c) => errorText(new ApiError(toErrorCode(c), '', false))} />
      ))}
    </Screen>
  );
}

function OpCard({ op, errorText }: { op: OutboxOperation; errorText: (code: string) => string }) {
  const { t } = useTranslation();
  const p = op.payload as Record<string, unknown>;
  const title = String(p.name ?? p.status ?? op.action ?? op.entityId.slice(0, 8));
  return (
    <Card testID={`op-${op.status}`}>
      <Row>
        <Pill label={t(`sync.entity.${op.entity}`)} tone="primary" />
        <Pill label={op.action ?? t(`sync.op.${op.op}`)} />
        <Row style={{ flex: 1, justifyContent: 'flex-end' }}>
          <SyncBadge status={op.status} />
        </Row>
      </Row>
      <Body style={{ fontWeight: '700' }}>{title}</Body>
      <Body muted>{new Date(op.createdAt).toLocaleString()} · {t('sync.attempts', { count: op.attempts })}</Body>
      {op.lastErrorCode && op.status !== 'CONFLICT' ? <Body muted>{errorText(op.lastErrorCode)}</Body> : null}
      {op.status === 'FAILED' || op.status === 'BLOCKED_BY_POLICY' ? (
        <Button testID="retry-op" title={t('common.retry')} variant="secondary" onPress={() => actions.retryOp(op.operationId)} />
      ) : null}
      {op.status === 'CONFLICT' ? (
        <>
          <Body>{t('sync.conflictHelp')}</Body>
          {op.serverRecord ? <Body muted>Server: {String((op.serverRecord as Record<string, unknown>).notes ?? (op.serverRecord as Record<string, unknown>).status ?? '')}</Body> : null}
          <Body muted>Mine: {String(p.notes ?? p.status ?? '')}</Body>
          <Row>
            <Button testID="keep-server" title={t('sync.keepServer')} variant="secondary" style={{ flex: 1 }} onPress={() => actions.resolveConflict(op.operationId, 'KEEP_SERVER')} />
            <Button testID="keep-mine" title={t('sync.keepMine')} style={{ flex: 1 }} onPress={() => actions.resolveConflict(op.operationId, 'KEEP_MINE')} />
          </Row>
        </>
      ) : null}
    </Card>
  );
}
