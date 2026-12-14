import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { actions, repos, todayStr, useApp } from '../../core/app';
import { getLocation, locationPermission } from '../../core/location';
import { formatTime } from '../../i18n';
import { Body, Button, Card, Loading, Screen, SyncBadge, Title } from '../../ui/components';
import { useErrorText, useLocalQuery } from '../../ui/hooks';

export default function AttendanceScreen() {
  const { t, i18n } = useTranslation();
  const online = useApp((s) => s.online);
  const allowOffline = useApp((s) => s.bootstrap?.policies.allowOfflineAttendance ?? false);
  const errorText = useErrorText();
  const { data: att, loading } = useLocalQuery(() => repos.attendance.forDate(todayStr()));
  const [perm, setPerm] = useState<'granted' | 'denied' | 'undetermined' | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    locationPermission().then(setPerm);
  }, []);

  if (loading || perm === null) return <Loading />;
  const blockedOffline = !online && !allowOffline;

  async function mark(kind: 'in' | 'out') {
    setBusy(true);
    setMsg(null);
    try {
      const loc = await getLocation(true);
      if (!loc) setMsg(t('attendance.locationDenied'));
      if (kind === 'in') await actions.attendanceCheckIn(loc);
      else await actions.attendanceCheckOut(loc);
      if (!online) setMsg(t('attendance.savedOffline'));
      setPerm(await locationPermission());
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen edges={[]} testID="attendance-screen">
      <Title>{t('attendance.title')}</Title>
      {perm === 'undetermined' ? (
        <Card>
          <Body style={{ fontWeight: '700' }}>{t('attendance.locationRationaleTitle')}</Body>
          <Body muted>{t('attendance.locationRationale')}</Body>
        </Card>
      ) : null}
      {att ? (
        <Card>
          <SyncBadge status={att.syncStatus} />
          {att.checkInAt ? <Body>{t('home.checkedInAt', { time: formatTime(att.checkInAt, i18n.language) })}</Body> : null}
          {att.checkOutAt ? <Body>{t('home.checkedOutAt', { time: formatTime(att.checkOutAt, i18n.language) })}</Body> : null}
        </Card>
      ) : null}
      {blockedOffline ? <Body muted>{t('attendance.offlineNotAllowed')}</Body> : null}
      {!att?.checkInAt ? (
        <Button testID="attendance-check-in" title={t('attendance.checkIn')} loading={busy} disabled={blockedOffline} onPress={() => mark('in')} />
      ) : !att.checkOutAt ? (
        <Button testID="attendance-check-out" title={t('attendance.checkOut')} loading={busy} disabled={blockedOffline} onPress={() => mark('out')} />
      ) : (
        <Body testID="attendance-done">{t('attendance.done')}</Body>
      )}
      {msg ? <Body muted>{msg}</Body> : null}
    </Screen>
  );
}
