import { router } from 'expo-router';
import { Linking } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, todayStr, useApp } from '../../../core/app';
import { formatTime } from '../../../i18n';
import { Body, Button, Card, Pill, Row, Screen, Title } from '../../../ui/components';
import { useLocalQuery } from '../../../ui/hooks';

export default function Home() {
  const { t, i18n } = useTranslation();
  const boot = useApp((s) => s.bootstrap);
  const gate = useApp((s) => s.gate);
  const counts = useApp((s) => s.counts);
  const today = todayStr();
  const { data } = useLocalQuery(async () => {
    const [att, visits] = await Promise.all([repos.attendance.forDate(today), repos.visits.listForDate(today)]);
    return { att, visits };
  }, [today]);

  const visits = data?.visits ?? [];
  const doneStates = new Set(boot?.workflows.visit.states.filter((s) => s.category === 'DONE' || s.category === 'CANCELLED').map((s) => s.code));
  const done = visits.filter((v) => doneStates.has(v.status)).length;
  const next = visits.find((v) => !doneStates.has(v.status));
  const att = data?.att;

  return (
    <Screen testID="home-screen">
      <Title>{t('home.greeting', { name: boot?.user.name ?? '' })}</Title>
      <Body muted>{boot?.tenant.name}</Body>

      {gate?.kind === 'RECOMMENDED_UPDATE' ? (
        <Card testID="recommended-update-banner">
          <Body style={{ fontWeight: '700' }}>{t('gate.recommendedTitle')}</Body>
          <Body muted>{t('gate.recommendedBody', { version: gate.latestVersionName })}</Body>
          <Row>
            <Button title={t('gate.updateNow')} onPress={() => Linking.openURL(gate.storeUrl)} style={{ flex: 1 }} />
            <Button testID="recommended-later" title={t('gate.later')} variant="secondary" onPress={() => actions.dismissRecommended(gate.latestBuild)} style={{ flex: 1 }} />
          </Row>
        </Card>
      ) : null}

      <Card onPress={() => router.push('/(app)/attendance')} testID="home-attendance" accessibilityLabel={t('home.attendance')}>
        <Body style={{ fontWeight: '700' }}>{t('home.attendance')}</Body>
        <Body muted>
          {att?.checkOutAt
            ? t('home.checkedOutAt', { time: formatTime(att.checkOutAt, i18n.language) })
            : att?.checkInAt
              ? t('home.checkedInAt', { time: formatTime(att.checkInAt, i18n.language) })
              : t('home.notCheckedIn')}
        </Body>
        {!att?.checkInAt ? <Button title={t('home.openAttendance')} onPress={() => router.push('/(app)/attendance')} /> : null}
      </Card>

      <Card>
        <Body style={{ fontWeight: '700' }}>{t('home.todayVisits')}</Body>
        <Body muted>{t('home.visitsProgress', { done, total: visits.length })}</Body>
        {next ? (
          <Button testID="start-next-visit" title={`${t('home.startNext')} → ${next.customerName ?? ''}`} onPress={() => router.push(`/(app)/visit/${next.id}`)} />
        ) : visits.length ? (
          <Body>{t('home.allDone')}</Body>
        ) : null}
      </Card>

      {counts.pending + counts.failed + counts.conflicts > 0 ? (
        <Card onPress={() => router.push('/(app)/(tabs)/sync')} accessibilityLabel={t('home.pendingSync')}>
          <Row>
            <Body style={{ fontWeight: '700', flex: 1 }}>{t('home.pendingSync')}</Body>
            <Pill tone={counts.conflicts || counts.failed ? 'danger' : 'warning'} label={String(counts.pending + counts.failed + counts.conflicts)} />
          </Row>
        </Card>
      ) : null}
    </Screen>
  );
}
