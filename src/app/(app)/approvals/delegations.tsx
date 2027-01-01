import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { hasAnyPermission } from '../../../core/authz';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../ui/fieldwork';
import { formatDateValue } from '../../../ui/forms/pickers';
import { useErrorText } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { DateButton, goBackOr, PersonPicker, useOpKey } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Approval delegation (PHASE10 §4 screen 38): while I am away, a person in my scope decides my approvals for a date
 * range (`POST /approvals/delegations`; all request kinds). My delegations listed with their status. Online only.
 */
export default function DelegationsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => hasAnyPermission(s.bootstrap, ['approval.delegation.manage']));
  return (
    <ModuleGate module="approvals">
      <AllowedGate allowed={allowed} title={t('approvals.delegations.title')}>
        <Delegations />
      </AllowedGate>
    </ModuleGate>
  );
}

function Delegations() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const meId = useApp((s) => s.bootstrap?.user.id ?? '');
  const today = useOrgToday();
  const view = useCachedRead(() => actions.approvalDelegations(), []);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [from, setFrom] = useState<string | null>(today);
  const [to, setTo] = useState<string | null>(today);
  const [reason, setReason] = useState('');
  const [errs, setErrs] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [, renew, keyFor] = useOpKey();

  async function save() {
    const e = { person: !person, range: !from || !to || to < from, reason: !reason.trim() };
    setErrs(e);
    if (Object.values(e).some(Boolean)) return;
    setBusy(true);
    setError(null);
    try {
      const body = { toUserId: person!.id, startsOn: from!, endsOn: to!, entityKeys: [], reason: reason.trim() };
      await actions.createDelegation(body, keyFor(body));
      renew();
      setSaved(true);
      setPerson(null);
      setReason('');
      void view.reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  let list;
  if (view.loading && !view.data) list = <Loading variant="list" count={2} />;
  else if (!view.data && !online) list = <Body muted>{t('team.offlineEmpty')}</Body>;
  else if (!view.data) list = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else if (!view.data.length) list = <Empty icon="person" message={t('approvals.delegations.empty')} />;
  else
    list = view.data.map((d) => (
      <Card key={d.id} testID={`delegation-${d.id}`}>
        <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <Body style={{ fontWeight: '700' }}>{d.to.name}</Body>
          <Pill label={t(`approvals.delegations.status.${d.status}`, { defaultValue: t('common.unknownCode') })} tone={d.status === 'ACTIVE' ? 'success' : 'neutral'} />
        </Row>
        <Body muted>{`${formatDateValue(d.startsOn, i18n.language)} – ${formatDateValue(d.endsOn, i18n.language)}`}</Body>
        {d.reason ? <Body muted>{d.reason}</Body> : null}
      </Card>
    ));
  return (
    <Screen testID="delegations-screen" scroll={false} padded={false} header={<ScreenHeader title={t('approvals.delegations.title')} onBack={() => goBackOr()} backTestID="delegations-back" />}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} refreshControl={<RefreshControl refreshing={view.loading && !!view.data} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}>
        <AsOfNotice testID="delegations-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <Body>{t('approvals.delegations.explain')}</Body>
        <View style={{ gap: spacing.sm }} testID="delegations-form">
          <Button testID="delegations-person" variant="secondary" icon="person" title={person ? person.name : t('approvals.other.pickPerson')} onPress={() => setPicking(true)} />
          {errs.person ? <Body testID="delegations-person-error" style={{ color: theme.danger }}>{t('common.required')}</Body> : null}
          <DateButton testID="delegations-from" label={t('team.absent.from')} value={from} onChange={setFrom} today={today} min={today} />
          <DateButton testID="delegations-to" label={t('team.absent.to')} value={to} onChange={setTo} today={today} min={from ?? today} error={errs.range ? t('team.absent.rangeBad') : null} />
          <TextField testID="delegations-reason" label={`${t('approvals.reason')} *`} value={reason} onChangeText={setReason} maxLength={500} error={errs.reason ? t('approvals.reasonRequired') : null} />
          {!online ? <Body muted testID="delegations-offline">{t('team.onlineOnly')}</Body> : null}
          {error ? <Body testID="delegations-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
          {saved ? <Body testID="delegations-saved" style={{ color: theme.success }}>{t('approvals.delegations.saved')}</Body> : null}
          <Button testID="delegations-save" icon="check" title={t('approvals.delegations.save')} loading={busy} disabled={!online} onPress={() => void save()} />
        </View>
        <SectionLabel text={t('approvals.delegations.mine')} />
        {list}
      </ScrollView>
      <PersonPicker visible={picking} title={t('approvals.other.pickPerson')} exclude={[meId]} testID="delegations-people" onClose={() => setPicking(false)} onPick={(p) => { setPerson({ id: p.userId, name: p.name }); setPicking(false); }} />
    </Screen>
  );
}
