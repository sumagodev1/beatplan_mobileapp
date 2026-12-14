import { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, engine, useApp } from '../../../core/app';
import type { OutboxOperation } from '../../../core/sync/types';
import { Body, Button, Card, Empty, ErrorView, IconChip, Loading, Pill, Row, Screen, ScreenHeader, SyncBadge } from '../../../ui/components';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { font, radius, shadow, spacing, TOUCH_MIN, useTheme } from '../../../ui/theme';
import { ApiError, toErrorCode } from '../../../core/api/types';
import { formatDateTime } from '../../../i18n';
import { label, stateOf } from '../../../core/workflow/workflow';
import { ENTITY_MODULE, isModuleEnabled } from '../../../core/modules';
import { MODULE_NOT_ENABLED } from '../../../core/sync/syncEngine';
import { useModuleName } from '../../../ui/moduleGate';

/** Sync centre: queue, failures (retry) and Conflict Manager. Nothing is ever silently dropped. */
export default function SyncCentre() {
  const { t, i18n } = useTranslation();
  const { online, syncing, lastSyncAt } = useApp();
  const errorText = useErrorText();
  const theme = useTheme();
  const [tab, setTab] = useState<'queue' | 'conflicts' | 'failed'>('queue');
  const { data, error: loadError, reload } = useLocalQuery(() => engine.listOperations());
  const ops = data ?? [];
  const lists = {
    queue: ops.filter((o) => o.status === 'QUEUED' || o.status === 'SYNCING'),
    conflicts: ops.filter((o) => o.status === 'CONFLICT'),
    failed: ops.filter((o) => o.status === 'FAILED' || o.status === 'BLOCKED_BY_POLICY'),
  };
  const shown = lists[tab];
  // Derived from the same list shown below so the summary and the list can never disagree.
  const allSynced = !syncing && data !== null && lists.queue.length + lists.conflicts.length + lists.failed.length === 0;

  const header = (
    <ScreenHeader menu title={t('sync.title')} subtitle={lastSyncAt ? t('sync.lastSync', { time: formatDateTime(lastSyncAt, i18n.language) }) : t('sync.never')}>
      <Row style={{ gap: spacing.sm }}>
        <StatOnHero value={lists.queue.length} label={t('sync.tab.queue')} />
        <StatOnHero value={lists.conflicts.length} label={t('sync.tab.conflicts')} alert={lists.conflicts.length > 0} />
        <StatOnHero value={lists.failed.length} label={t('sync.tab.failed')} alert={lists.failed.length > 0} />
      </Row>
    </ScreenHeader>
  );

  return (
    <Screen testID="sync-screen" header={header}>
      <Button testID="sync-now" icon="sync" title={syncing ? t('sync.syncing') : t('sync.syncNow')} loading={syncing} disabled={!online} onPress={() => actions.syncNow(true)} />
      {allSynced ? (
        <Card>
          <Row style={{ gap: spacing.md }}>
            <IconChip name="check" tone="success" size={40} />
            <Body testID="all-synced" style={{ flex: 1, fontWeight: '700' }}>{t('sync.allSynced')}</Body>
          </Row>
        </Card>
      ) : null}
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: spacing.xs, backgroundColor: theme.surface, borderRadius: radius.lg, padding: spacing.xs, ...shadow(theme) }}>
        {(['queue', 'conflicts', 'failed'] as const).map((k) => {
          const selected = tab === k;
          const count = lists[k].length;
          const name = t(`sync.tab.${k}`);
          const alert = count > 0 && k !== 'queue';
          return (
            <Pressable
              key={k}
              testID={`sync-tab-${k}`}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={t('sync.tabLabel', { name, count })}
              onPress={() => setTab(k)}
              style={{
                flex: 1, minHeight: TOUCH_MIN, borderRadius: radius.md, paddingHorizontal: spacing.xs,
                alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: spacing.xs,
                backgroundColor: selected ? theme.hero : 'transparent',
              }}
            >
              <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: font.sm, fontWeight: selected ? '700' : '600', color: selected ? theme.onHero : theme.textMuted }}>
                {name}
              </Text>
              <View style={{ minWidth: 22, paddingHorizontal: 6, borderRadius: radius.pill, backgroundColor: alert ? theme.danger : selected ? theme.heroButton : theme.primaryBg }}>
                <Text testID={`sync-tab-${k}-count`} style={{ fontSize: font.xs, fontWeight: '800', textAlign: 'center', color: alert ? theme.onDanger : selected ? theme.onHero : theme.primaryText }}>
                  {count}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      {loadError ? <ErrorView message={t('common.loadFailed')} onRetry={reload} /> : null}
      {data === null && !loadError ? <Loading variant="list" count={3} /> : null}
      {data !== null && shown.length === 0 ? <Empty icon={tab === 'failed' ? 'info' : 'check'} message={t(tab === 'queue' ? 'sync.emptyQueue' : tab === 'conflicts' ? 'sync.emptyConflicts' : 'sync.emptyFailed')} /> : null}
      {shown.map((op) => (
        <OpCard key={op.operationId} op={op} errorText={(c) => errorText(new ApiError(toErrorCode(c), '', false))} />
      ))}
    </Screen>
  );
}

function OpCard({ op, errorText }: { op: OutboxOperation; errorText: (code: string) => string }) {
  const { t, i18n } = useTranslation();
  const wf = useApp((s) => s.bootstrap?.workflows.visit);
  const modules = useApp((s) => s.bootstrap?.modules);
  const moduleName = useModuleName();
  // Kept on the phone because the organization switched the module off (PHASE3_CONTRACT §4): not an error of
  // the user; it is sent automatically once the module is enabled again.
  const waitingForModule = op.status === 'BLOCKED_BY_POLICY' && op.lastErrorCode === MODULE_NOT_ENABLED;
  const moduleKey = ENTITY_MODULE[op.entity];
  const moduleStillOff = waitingForModule && !isModuleEnabled(modules, moduleKey);
  const p = op.payload as Record<string, unknown>;
  const server = (op.serverRecord ?? null) as Record<string, unknown> | null;
  // Status codes are tenant workflow data: show the workflow state label, never the raw code.
  const statusLabel = (code: unknown): string => {
    if (code === undefined || code === null || code === '') return '';
    const c = String(code);
    const st = op.entity === 'visit' && wf ? stateOf(wf, c) : undefined;
    return st ? label(st.labels, i18n.language, c) : t(`status.${c}`, { defaultValue: c });
  };
  // Action codes (check_in, complete…): translated label, else the label of the state the transition leads to.
  const actionLabel = (action: string): string => {
    if (i18n.exists(`sync.action.${action}`)) return t(`sync.action.${action}`);
    const to = op.entity === 'visit' && wf ? wf.transitions.find((tr) => tr.action === action)?.to : undefined;
    return to ? statusLabel(to) : t('sync.op.ACTION');
  };
  const opLabel = op.action ? actionLabel(op.action) : t(`sync.op.${op.op}`);
  const title = p.name ? String(p.name) : p.status ? statusLabel(p.status) : op.action ? opLabel : op.entityId.slice(0, 8);
  const valueOf = (r: Record<string, unknown>) => (r.notes ? String(r.notes) : statusLabel(r.status));
  // KEEP_SERVER throws my change away: never on a single tap.
  const confirmKeepServer = () =>
    Alert.alert(t('sync.keepServerConfirmTitle'), t('sync.keepServerConfirmBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('sync.keepServerConfirm'), style: 'destructive', onPress: () => void actions.resolveConflict(op.operationId, 'KEEP_SERVER') },
    ]);
  return (
    <Card testID={`op-${op.status}`}>
      <Row>
        <Pill label={t(`sync.entity.${op.entity}`)} tone="primary" />
        <Pill label={opLabel} />
        <Row style={{ flex: 1, justifyContent: 'flex-end' }}>
          <SyncBadge status={op.status} />
        </Row>
      </Row>
      <Body style={{ fontWeight: '700' }}>{title}</Body>
      <Body muted>{formatDateTime(op.createdAt, i18n.language)} · {t('sync.attempts', { count: op.attempts })}</Body>
      {waitingForModule ? (
        <Body testID="op-waiting-module" muted>{t('sync.waitingModule', { module: moduleName(moduleKey) })}</Body>
      ) : op.lastErrorCode && op.status !== 'CONFLICT' ? (
        <Body muted>{errorText(op.lastErrorCode)}</Body>
      ) : null}
      {op.status === 'FAILED' || (op.status === 'BLOCKED_BY_POLICY' && !moduleStillOff) ? (
        <Button testID="retry-op" title={t('common.retry')} variant="secondary" onPress={() => actions.retryOp(op.operationId)} />
      ) : null}
      {op.status === 'CONFLICT' ? (
        <>
          <Body>{t('sync.conflictHelp')}</Body>
          {server ? <Body muted>{t('sync.serverValue', { value: valueOf(server) })}</Body> : null}
          <Body muted>{t('sync.myValue', { value: valueOf(p) })}</Body>
          <Row>
            <Button testID="keep-server" title={t('sync.keepServer')} variant="secondary" style={{ flex: 1 }} onPress={confirmKeepServer} />
            <Button testID="keep-mine" title={t('sync.keepMine')} style={{ flex: 1 }} onPress={() => actions.resolveConflict(op.operationId, 'KEEP_MINE')} />
          </Row>
        </>
      ) : null}
    </Card>
  );
}

/** Count tile on the dark header (queue / conflicts / issues at a glance). */
function StatOnHero({ value, label: text, alert }: { value: number; label: string; alert?: boolean }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={`${text}: ${value}`} style={{ flex: 1, backgroundColor: theme.heroButton, borderRadius: radius.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, gap: 2 }}>
      <Text style={{ color: theme.onHero, fontSize: font.xl, fontWeight: '800' }}>{value}</Text>
      <Row style={{ gap: 4 }}>
        {alert ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.accent }} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.onHeroMuted, fontSize: font.xs, fontWeight: '600' }}>{text}</Text>
      </Row>
    </View>
  );
}
