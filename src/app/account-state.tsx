import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { Body, Button, Card, Screen, Title } from '../ui/components';
import { InlineError } from '../ui/authComponents';
import { useErrorText } from '../ui/hooks';
import { goAfterSignIn, routeAuthError } from '../ui/authFlow';

/**
 * State screens (S04-412..415): account inactive / suspended / expired, device limit reached,
 * channel not allowed, device revoked (with or without wipe), session expired, and
 * "could not finish signing in" (network failure + retry).
 */
export default function AccountState() {
  const { t, i18n } = useTranslation();
  const notice = useApp((s) => s.authNotice);
  const online = useApp((s) => s.online);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorText = useErrorText();

  const code = notice?.code ?? 'SESSION_EXPIRED';
  const d = notice?.details ?? {};
  let titleKey = `accountState.${code}.title`;
  let bodyKey = `accountState.${code}.body`;
  let params: Record<string, unknown> = {};
  if (code === 'TENANT_SUSPENDED' && d.status === 'ARCHIVED') {
    titleKey = 'accountState.TENANT_ARCHIVED.title';
    bodyKey = 'accountState.TENANT_ARCHIVED.body';
  } else if (code === 'TENANT_SUSPENDED' && d.status === 'EXPIRED') {
    titleKey = 'accountState.TENANT_EXPIRED.title';
    bodyKey = 'accountState.TENANT_EXPIRED.body';
  } else if (code === 'DEVICE_REVOKED') {
    bodyKey = d.wipe === true ? 'accountState.DEVICE_REVOKED.bodyWipe' : 'accountState.DEVICE_REVOKED.bodyKeep';
  } else if (code === 'SESSION_EXPIRED' && (d.reason === 'SESSION_REVOKED' || d.reason === 'REFRESH_TOKEN_REUSE')) {
    // C4/C10: the server ended this session (signed out elsewhere, phone re-activated, or a reused token).
    bodyKey = d.reason === 'SESSION_REVOKED' ? 'accountState.SESSION_EXPIRED.bodyRevoked' : 'accountState.SESSION_EXPIRED.bodyReuse';
  } else if (code === 'CHANNEL_NOT_ALLOWED' && typeof d.permission === 'string' && d.sessionEnded === true) {
    // Review M5: the role kept the mobile channel but lost the mobile access permission mid-session ("you were signed
    // out"). Refused at sign-in (never had access, e.g. an Org Admin) → the plain "not for your role" body.
    bodyKey = 'accountState.CHANNEL_NOT_ALLOWED.bodyAccess';
  } else if (code === 'ACCOUNT_INACTIVE' && d.deactivated === true) {
    // PHASE5_CONTRACT §11: deactivated by an administrator while signed in (401 ACCOUNT_INACTIVE).
    bodyKey = 'accountState.ACCOUNT_INACTIVE.bodyDeactivated';
  } else if (code === 'DEVICE_LIMIT_REACHED' && typeof d.maxDevices === 'number') {
    bodyKey = 'accountState.DEVICE_LIMIT_REACHED.bodyMax';
    params = { count: d.maxDevices };
  }
  // Unknown codes must never show a raw translation key: fall back to the generic "session ended" text.
  if (!i18n.exists(titleKey) || !i18n.exists(bodyKey)) {
    titleKey = 'accountState.SESSION_EXPIRED.title';
    bodyKey = 'accountState.SESSION_EXPIRED.body';
  }

  async function retry() {
    setBusy(true);
    setError(null);
    try {
      await actions.finishSignIn();
      goAfterSignIn();
    } catch (e) {
      if (!routeAuthError(e)) setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function backToSignIn() {
    if (code === 'SIGN_IN_INCOMPLETE') await actions.logout(false); // drop the half-finished session
    actions.clearAuthNotice();
    router.replace(useApp.getState().orgCode ? '/(auth)/login' : '/(auth)/org-code');
  }

  return (
    <Screen testID={`account-state-${code}`}>
      <Title>{t(titleKey)}</Title>
      <Card>
        <Body testID="account-state-body">{t(bodyKey, params)}</Body>
      </Card>
      {typeof d.unsynced === 'number' && d.unsynced > 0 ? (
        <Body testID="account-state-unsynced">{t('accountState.unsyncedKept', { count: d.unsynced })}</Body>
      ) : null}
      {code !== 'SIGN_IN_INCOMPLETE' && code !== 'SESSION_EXPIRED' ? <Body muted>{t('accountState.contactAdmin')}</Body> : null}
      <InlineError message={error} />
      {code === 'SIGN_IN_INCOMPLETE' ? (
        <Button testID="account-state-retry" title={t('common.retry')} onPress={retry} loading={busy} disabled={!online} />
      ) : null}
      <Button
        testID="account-state-back"
        title={t('accountState.backToSignIn')}
        variant={code === 'SIGN_IN_INCOMPLETE' ? 'ghost' : 'primary'}
        onPress={backToSignIn}
      />
    </Screen>
  );
}
