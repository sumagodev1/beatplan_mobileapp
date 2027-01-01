import { useState } from 'react';
import { router } from 'expo-router';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../core/app';
import { hasAnyPermission } from '../../../core/authz';
import { EXCEPTION_STATUSES, type ExceptionRow } from '../../../core/team/reads';
import { Body, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel } from '../../../ui/components';
import { AsOfNotice, ListCutNotice, useCachedRead } from '../../../ui/fieldwork';
import { formatDateValue } from '../../../ui/forms/pickers';
import { useErrorText } from '../../../ui/hooks';
import { goBackOr, TeamGate, usePolling } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Exceptions + replanning (PHASE10 §4 screen 39, MG-04): my team's exceptions by status (missed, pending, absence,
 * present-without-visit, planned move) and the open replanning events. Tap → detail with actions.
 */
export default function ExceptionsRoute() {
  return (
    <TeamGate navKey="team-exceptions">
      <Exceptions />
    </TeamGate>
  );
}

function Exceptions() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const canReplan = useApp((s) => hasAnyPermission(s.bootstrap, ['replan.record.manage', 'exception.record.view']));
  const [status, setStatus] = useState<string>('OPEN');
  const view = useCachedRead(() => actions.teamExceptions(status), [status]);
  const events = useCachedRead(() => (canReplan ? actions.replanningEvents() : Promise.resolve({ cached: { data: [], fetchedAt: Date.now() } })), [canReplan]);
  usePolling(view.reload);
  const open = (events.data ?? []).filter((e) => e.status === 'OPEN');
  const header = (
    <ScreenHeader title={t('teamExceptions.title')} onBack={() => goBackOr()} backTestID="exceptions-back">
      <Choice label={t('teamExceptions.statusLabel')} hideLabel testIDPrefix="exceptions-status" value={status} onChange={setStatus} options={EXCEPTION_STATUSES.map((s) => ({ value: s, label: t(`teamExceptions.status.${s}`) }))} />
    </ScreenHeader>
  );
  let list;
  if (view.loading && !view.data) list = <Loading variant="list" count={3} />;
  else if (!view.data && !online) list = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data) list = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else if (!view.data.length) list = <Empty icon="issue" message={t('teamExceptions.empty')} />;
  else list = view.data.map((x) => <ExceptionCard key={x.id} x={x} lang={i18n.language} />);
  return (
    <Screen testID="exceptions-screen" header={header} scroll={false} padded={false}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} refreshControl={<RefreshControl refreshing={view.loading && !!view.data} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}>
        <AsOfNotice testID="exceptions-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <ListCutNotice testID="exceptions-cut" list={view.data} />
        {open.length ? (
          <View style={{ gap: spacing.sm }} testID="exceptions-events">
            <SectionLabel text={t('teamExceptions.events', { count: open.length })} />
            {open.map((e) => (
              <Card key={e.id} testID={`exceptions-event-${e.id}`} onPress={() => router.push({ pathname: '/(app)/team/replanning/[id]', params: { id: e.id } })}>
                <Body style={{ fontWeight: '700' }}>{t('teamExceptions.eventTitle', { name: e.userName ?? t('common.notAvailable') })}</Body>
                <Body muted>{`${formatDateValue(e.fromDate, i18n.language)} – ${formatDateValue(e.toDate, i18n.language)} · ${t('teamExceptions.openCount', { count: e.openCount })}`}</Body>
              </Card>
            ))}
          </View>
        ) : null}
        <SectionLabel text={t('teamExceptions.list')} />
        {list}
      </ScrollView>
    </Screen>
  );
}

export function ExceptionCard({ x, lang }: { x: ExceptionRow; lang: string }) {
  const { t } = useTranslation();
  return (
    <Card testID={`exception-${x.id}`} onPress={() => router.push({ pathname: '/(app)/team/exception/[id]', params: { id: x.id } })}>
      <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Body style={{ fontWeight: '700' }}>{t(`teamExceptions.kind.${x.kind}`, { defaultValue: t('common.unknownCode') })}</Body>
        <Pill label={t(`teamExceptions.status.${x.status}`, { defaultValue: t('common.unknownCode') })} tone={x.status === 'OPEN' ? 'warning' : 'neutral'} />
      </Row>
      <Body>{[x.userName, x.customerName].filter(Boolean).join(' · ')}</Body>
      <Body muted>{formatDateValue(x.date, lang)}</Body>
      <Row style={{ flexWrap: 'wrap' }}>
        {x.carryForwardCount ? <Pill icon="history" label={t('teamExceptions.carried', { count: x.carryForwardCount })} tone="info" /> : null}
        {x.escalationLevel ? <Pill icon="flag" label={t('teamExceptions.escalated', { level: x.escalationLevel })} tone="danger" /> : null}
        {x.approvalRequestId ? <Pill icon="approvals" label={t('teamExceptions.waitingApproval')} tone="info" /> : null}
      </Row>
    </Card>
  );
}
