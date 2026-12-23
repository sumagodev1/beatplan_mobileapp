import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { hasAnyPermission } from '../../../core/authz';
import { Body, Button, Screen, ScreenHeader, TextField } from '../../../ui/components';
import { useErrorText } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { DateButton, goBackOr, useOpKey } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Mark absent (PHASE10 §4 screen 39): opens a replanning event for one person and a date range
 * (`POST /mobile/replanning-events`); the server turns their planned work into exceptions to reschedule / reassign.
 * Online only; the idempotency key makes a retry safe.
 */
export default function AbsentRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => hasAnyPermission(s.bootstrap, ['replan.record.manage']));
  return (
    <ModuleGate module="beat_planning">
      <AllowedGate allowed={allowed} title={t('team.absent.title')}>
        <Absent />
      </AllowedGate>
    </ModuleGate>
  );
}

function Absent() {
  const { t } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const today = useOrgToday();
  const { userId = '', name = '', date } = useLocalSearchParams<{ userId: string; name?: string; date?: string }>();
  const [from, setFrom] = useState<string | null>(date && date >= today ? date : today);
  const [to, setTo] = useState<string | null>(date && date >= today ? date : today);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [, renew, keyFor] = useOpKey();
  const rangeBad = !!from && !!to && to < from;

  async function save() {
    if (!from || !to || rangeBad) return;
    setBusy(true);
    setError(null);
    try {
      const body = { userId, fromDate: from, toDate: to, ...(reason.trim() ? { reason: reason.trim() } : {}) };
      const ev = await actions.createReplanning(body, keyFor(body));
      renew();
      router.replace({ pathname: '/(app)/team/replanning/[id]', params: { id: ev.id } });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen testID="absent-screen" header={<ScreenHeader title={t('team.absent.title')} subtitle={name} onBack={() => goBackOr()} backTestID="absent-back" />}>
      <Body>{t('team.absent.explain', { name })}</Body>
      <DateButton testID="absent-from" label={t('team.absent.from')} value={from} onChange={setFrom} today={today} min={today} />
      <DateButton testID="absent-to" label={t('team.absent.to')} value={to} onChange={setTo} today={today} min={from ?? today} error={rangeBad ? t('team.absent.rangeBad') : null} />
      <TextField testID="absent-reason" label={t('team.absent.reason')} value={reason} onChangeText={setReason} maxLength={500} />
      {!online ? <Body testID="absent-offline" muted>{t('team.onlineOnly')}</Body> : null}
      {error ? <Body testID="absent-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
      <Button testID="absent-save" icon="check" title={t('team.absent.save')} loading={busy} disabled={!online || !from || !to || rangeBad} onPress={() => void save()} style={{ marginTop: spacing.md }} />
    </Screen>
  );
}
