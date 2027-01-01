import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp, useOrgToday } from '../../core/app';
import { canViewTargets, gateAllows, hasAnyPermission, webChannelAllowed } from '../../core/authz';
import { TEAM_FIGURES_PERMISSIONS } from '../../core/insights/teamFigures';
import { targetSubject, type TargetPeriodKind, type TargetSubject } from '../../core/targets';
import { formatDate, formatDateTime } from '../../i18n';
import { Body, Button, Choice, Empty, ErrorView, Loading, Screen, ScreenHeader } from '../../ui/components';
import { KeptCopyNotice } from '../../ui/fieldwork';
import { useErrorText } from '../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../ui/moduleGate';
import { isNavScreenAllowed } from '../../ui/navItems';
import { AllowedGate } from '../../ui/permissionGate';
import { TargetRowCard, useMyTargets } from '../../ui/targets';
import { spacing, useTheme } from '../../ui/theme';

/**
 * My targets (PHASE8 §3/§4), read-only: Target / Planned / Actual / Gap / Achievement per target type for the current
 * month or week. Fetched online; offline the copy kept on the phone is shown with its "as of" time. Needs module
 * `targets` and the target view permission.
 *
 * P11-M137: opened from a notice (`target.shortfall`), the link says whose target of which period. My own: the month or
 * week it is about is chosen. Somebody else's: the server has no such answer for the phone, so that is said, never my own
 * figures as if they were theirs.
 */
export default function TargetsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewTargets(s.bootstrap));
  const me = useApp((s) => s.bootstrap?.user.id);
  const raw = useLocalSearchParams<Record<'periodId' | 'subjectKind' | 'subjectId', string>>() ?? {};
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
  const [periodId, subjectKind, subjectId] = [one(raw.periodId), one(raw.subjectKind), one(raw.subjectId)];
  const about = targetSubject({ subjectKind, subjectId }, me);
  const notice = `${periodId}:${subjectKind}:${subjectId}`;
  const [mineFor, setMineFor] = useState<string | null>(null);
  return (
    <ModuleGate module="targets">
      <AllowedGate allowed={allowed} title={t('targets.title')}>
        {about === 'MINE' || mineFor === notice ? (
          <Targets key={notice} periodId={about === 'MINE' ? periodId : undefined} />
        ) : (
          <SomebodyElses about={about} userId={subjectId} onMine={() => setMineFor(notice)} />
        )}
      </AllowedGate>
    </ModuleGate>
  );
}

const WHOSE = { PERSON: 'targetNotice.person', AREA: 'targetNotice.area', UNKNOWN: 'targetNotice.unknown' } as const;
const goBack = () => (router.canGoBack() ? router.back() : goHome());

function SomebodyElses({ about, userId, onMine }: { about: Exclude<TargetSubject, 'MINE'>; userId?: string; onMine: () => void }) {
  const { t } = useTranslation();
  const web = useApp((s) => webChannelAllowed(s.bootstrap) && hasAnyPermission(s.bootstrap, ['target.record.view']));
  const person = useApp((s) => about === 'PERSON' && !!userId && isNavScreenAllowed('team', s.bootstrap));
  const team = useApp((s) => about === 'AREA' && gateAllows(s.bootstrap, TEAM_FIGURES_PERMISSIONS));
  return (
    <Screen testID="targets-other" header={<ScreenHeader title={t('targets.short')} onBack={goBack} backTestID="targets-back" />}>
      <InfoNotice testID="targets-other-text" title={t(WHOSE[about])} body={t(web ? 'targetNotice.web' : 'targetNotice.onlyNotice')} />
      {person ? (
        <Button testID="targets-other-person" title={t('targetNotice.openPerson')} onPress={() => router.push({ pathname: '/(app)/team/member/[userId]', params: { userId: userId! } })} />
      ) : null}
      {team ? <Button testID="targets-other-team" title={t('insights.teamFigures')} onPress={() => router.push('/(app)/team-figures')} /> : null}
      <Button testID="targets-other-mine" variant="secondary" title={t('targetNotice.mine')} onPress={onMine} />
    </Screen>
  );
}

function Targets({ periodId }: { periodId?: string }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const [kind, setKind] = useState<TargetPeriodKind>('MONTH');
  const { cached, waiting, error, loading, reload } = useMyTargets(kind);
  const data = cached?.data ?? null;
  // The period of the notice is this month, else this week, else one that is over. That is said only when the server has
  // answered both; with an answer missing (offline) it is UNSURE, and looked up again once the phone is online.
  const [looking, setLooking] = useState<'MONTH' | 'WEEK' | 'EARLIER' | 'UNSURE' | null>(periodId ? 'MONTH' : null);
  const [sure, setSure] = useState(true);
  const [wasOffline, setWasOffline] = useState(false);
  if (looking === 'UNSURE' && wasOffline === online) {
    setWasOffline(!online);
    if (online) {
      setSure(true);
      setLooking('MONTH');
    }
  }
  if ((looking === 'MONTH' || looking === 'WEEK') && !loading) {
    const answered = online && !error && !!data;
    if (data?.periodId === periodId) setLooking(null);
    else if (looking === 'MONTH') {
      setSure(answered);
      setKind('WEEK');
      setLooking('WEEK');
    } else {
      setKind('MONTH');
      setLooking(sure && answered ? 'EARLIER' : 'UNSURE');
    }
  }
  // Trying again by hand also looks for the period of the notice again.
  const again = () => {
    if (looking === 'UNSURE') {
      setSure(true);
      setLooking('MONTH');
    }
    void reload();
  };
  const today = useOrgToday();
  // A kept copy of a period that already ended (offline at a month / week change) is labelled, never shown as current.
  const shown = data ?? waiting?.data ?? null;
  const stale = !!shown && (shown.periodEnd < today || shown.periodStart > today);

  let body;
  if (loading && !shown) body = <Loading variant="list" />;
  else if (!shown && !online) body = <Empty icon="offline" message={t('targets.offlineEmpty')} />;
  else if (!shown && error) body = <ErrorView message={errorText(error)} onRetry={again} />;
  else if (!shown || !shown.items.length) body = <Empty icon="target" message={t('targets.empty')} />;
  else {
    body = (
      <>
        <Body muted testID="targets-period">{t('targets.period', { from: formatDate(shown.periodStart, i18n.language), to: formatDate(shown.periodEnd, i18n.language) })}</Body>
        {stale ? <InfoNotice testID="targets-stale" title={t('targets.stale')} /> : null}
        {shown.items.map((r) => <TargetRowCard key={r.typeCode} row={r} limits={(cached ?? waiting)?.limits} testID={`target-row-${r.typeCode}`} />)}
        {!cached && waiting ? <Body muted testID="targets-kept">{t('targets.homeAsOf', { time: formatDateTime(waiting.fetchedAt, i18n.language) })}</Body> : null}
        {cached ? <KeptCopyNotice testID="targets-as-of" fetchedAt={cached.fetchedAt} error={error} offline={{ title: t('targets.asOf', { time: formatDateTime(cached.fetchedAt, i18n.language) }) }} /> : null}
        <Body muted>{t('targets.readOnly')}</Body>
      </>
    );
  }

  return (
    <Screen testID="targets-screen" scroll={false} padded={false} header={<ScreenHeader title={t('targets.title')} onBack={goBack} backTestID="targets-back" />}>
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={loading && !!data} onRefresh={again} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        <Choice
          hideLabel
          label={t('targets.periodKind')}
          testIDPrefix="targets-kind"
          value={kind}
          onChange={(v) => {
            setLooking(null);
            setKind(v as TargetPeriodKind);
          }}
          options={[
            { value: 'MONTH', label: t('targets.month') },
            { value: 'WEEK', label: t('targets.week') },
          ]}
        />
        {looking === 'EARLIER' ? <InfoNotice testID="targets-earlier" title={t('targetNotice.earlier')} /> : null}
        {looking === 'UNSURE' && data ? <InfoNotice testID="targets-unchecked" title={t('targetNotice.unchecked')} /> : null}
        {body}
      </ScrollView>
    </Screen>
  );
}
