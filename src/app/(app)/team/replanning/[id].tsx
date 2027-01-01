import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, uuid } from '../../../../core/app';
import { hasAnyPermission } from '../../../../core/authz';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel } from '../../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../../ui/fieldwork';
import { formatDateValue } from '../../../../ui/forms/pickers';
import { useErrorText } from '../../../../ui/hooks';
import { goBackOr, TeamGate, useOpKey, useReasonLabel } from '../../../../ui/team';
import { spacing, useTheme } from '../../../../ui/theme';
import { ExceptionCard } from '../exceptions';

/**
 * Replanning event (PHASE10 §4 screen 39): affected work (open exceptions), team availability and the server's
 * suggestions; "Apply suggestions" reassigns each open item to the suggested person / date (one idempotent REASSIGN
 * each, results shown per item), then Close or Cancel the event. Online only.
 */
export default function ReplanningRoute() {
  return (
    <TeamGate navKey="team-exceptions">
      <Replanning />
    </TeamGate>
  );
}

function Replanning() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const reasonLabel = useReasonLabel();
  const online = useApp((s) => s.online);
  const canManage = useApp((s) => hasAnyPermission(s.bootstrap, ['replan.record.manage']));
  const canAct = useApp((s) => hasAnyPermission(s.bootstrap, ['exception.record.action']));
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const view = useCachedRead(() => actions.replanningEvent(id), [id]);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: number; failed: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [key, renew] = useOpKey();

  async function apply() {
    const ev = view.data;
    if (!ev) return;
    setBusy('apply');
    setError(null);
    let ok = 0;
    let failed = 0;
    for (const s of ev.suggestions) {
      const x = ev.affected.find((a) => a.id === s.exceptionId && a.status === 'OPEN');
      if (!x) continue;
      try {
        await actions.exceptionAction(x.id, { version: x.version, action: 'REASSIGN', userId: s.userId, date: s.date }, uuid());
        ok++;
      } catch {
        failed++;
      }
    }
    setResult({ ok, failed });
    setBusy(null);
    void view.reload();
  }
  async function transition(action: 'close' | 'cancel') {
    if (!view.data) return;
    setBusy(action);
    setError(null);
    try {
      await actions.replanningTransition(id, { action, version: view.data.version }, key);
      renew();
      void view.reload();
    } catch (e) {
      setError(e);
      if ((e as { code?: string }).code === 'CONFLICT') {
        renew();
        void view.reload();
      }
    } finally {
      setBusy(null);
    }
  }

  const header = <ScreenHeader title={t('replanning.title')} subtitle={view.data?.userName ?? null} onBack={() => goBackOr()} backTestID="replanning-back" />;
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={3} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data && (view.error as { code?: string } | null)?.code === 'NOT_FOUND') body = <Empty icon="lock" message={t('team.notAvailable')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else {
    const ev = view.data;
    const isOpen = ev.status === 'OPEN';
    const usable = ev.suggestions.filter((s) => ev.affected.some((a) => a.id === s.exceptionId && a.status === 'OPEN'));
    body = (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}>
        <AsOfNotice testID="replanning-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <Card testID="replanning-facts">
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <Body style={{ fontWeight: '700' }}>{`${formatDateValue(ev.fromDate, i18n.language)} – ${formatDateValue(ev.toDate, i18n.language)}`}</Body>
            <Pill testID="replanning-status" label={t(`replanning.status.${ev.status}`, { defaultValue: t('common.unknownCode') })} tone={isOpen ? 'warning' : 'neutral'} />
          </Row>
          {ev.reason ? <Body muted>{reasonLabel(ev.reason)}</Body> : null}
          <Body>{t('replanning.counts', { open: ev.openCount, total: ev.affectedCount })}</Body>
        </Card>
        {!online && isOpen ? <Body muted testID="replanning-offline">{t('team.onlineOnly')}</Body> : null}
        {result ? <Body testID="replanning-result">{t('replanning.applied', { ok: result.ok, failed: result.failed })}</Body> : null}
        {error ? <Body testID="replanning-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
        {isOpen && canAct && usable.length ? (
          <View style={{ gap: spacing.sm }} testID="replanning-suggestions">
            <SectionLabel text={t('replanning.suggestions', { count: usable.length })} />
            {usable.map((s) => (
              <Card key={s.exceptionId} testID={`replanning-suggestion-${s.exceptionId}`}>
                {/* Simulator M5: each suggestion names its outlet (server name, else the affected item's). */}
                <Body style={{ fontWeight: '700' }}>{s.customerName ?? ev.affected.find((a) => a.id === s.exceptionId)?.customerName ?? t('common.notAvailable')}</Body>
                <Body>{t('replanning.suggestion', { name: s.userName, date: formatDateValue(s.date, i18n.language) })}</Body>
                <Body muted>{t(`replanning.basis.${s.basis}`, { defaultValue: t('replanning.basis.OTHER') })}</Body>
              </Card>
            ))}
            <Button testID="replanning-apply" icon="check" title={t('replanning.apply')} loading={busy === 'apply'} disabled={!online || !!busy} onPress={() => void apply()} />
          </View>
        ) : null}
        <SectionLabel text={t('replanning.affected')} />
        {!ev.affected.length ? <Body muted>{t('replanning.noAffected')}</Body> : ev.affected.map((x) => <ExceptionCard key={x.id} x={x} lang={i18n.language} />)}
        {ev.affectedHasMore ? <Body muted testID="replanning-affected-cut">{t('team.listCut', { count: ev.affected.length, total: ev.affectedTotal })}</Body> : null}
        {ev.availability.length ? (
          <View style={{ gap: spacing.sm }} testID="replanning-availability">
            <SectionLabel text={t('replanning.availability')} />
            {ev.availability.map((a) => (
              <Card key={a.userId}>
                <Body style={{ fontWeight: '700' }}>{a.userName}</Body>
                {a.days.map((d) => (
                  <Body key={d.date} muted>{t('replanning.day', { date: formatDateValue(d.date, i18n.language), free: d.free, capacity: d.capacity })}</Body>
                ))}
              </Card>
            ))}
          </View>
        ) : null}
        {isOpen && canManage ? (
          <Row style={{ flexWrap: 'wrap' }}>
            <Button testID="replanning-close" icon="check" title={t('replanning.close')} loading={busy === 'close'} disabled={!online || !!busy} onPress={() => void transition('close')} />
            <Button testID="replanning-cancel" variant="danger" title={t('replanning.cancel')} loading={busy === 'cancel'} disabled={!online || !!busy} onPress={() => void transition('cancel')} />
          </Row>
        ) : null}
      </ScrollView>
    );
  }
  return (
    <Screen testID="replanning-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}
