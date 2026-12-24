import { useState } from 'react';
import { Redirect, router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { Body, Button, Card, Screen, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { useErrorText } from '../../ui/hooks';
import { goAfterSignIn, routeAuthError } from '../../ui/authFlow';
import { pendingWorkList } from '../../ui/logout';

/**
 * M9: a different person is signing in while the previous user's work is still unsynced on this phone.
 * Nothing is wiped silently: cancel (the previous user can sign in and sync it) or explicitly discard it.
 */
export default function PreviousUserData() {
  const { t } = useTranslation();
  const pending = useApp((s) => s.previousUserPending);
  const online = useApp((s) => s.online);
  const [busy, setBusy] = useState<'cancel' | 'discard' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorText = useErrorText();

  if (!pending) return <Redirect href="/(auth)/login" />;

  async function cancel() {
    setBusy('cancel');
    try {
      await actions.logout(false); // drop the new user's tokens, keep the previous user's work
      router.replace('/(auth)/login');
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    setBusy('discard');
    setError(null);
    try {
      await actions.discardPreviousUserDataAndContinue();
      goAfterSignIn();
    } catch (e) {
      if (!routeAuthError(e)) setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen
      testID="previous-user-data-screen"
      footer={
        <>
          <Button testID="previous-user-cancel" title={t('previousUser.cancel')} onPress={cancel} loading={busy === 'cancel'} disabled={busy !== null} />
          <Button
            testID="previous-user-discard"
            title={t('previousUser.discard', { count: pending.count })}
            variant="danger"
            onPress={discard}
            loading={busy === 'discard'}
            disabled={busy !== null || !online}
          />
        </>
      }
    >
      <BrandMark />
      <Title>{t('previousUser.title')}</Title>
      <Card>
        <Body testID="previous-user-count">{t('previousUser.body', { count: pending.count })}</Body>
        {pendingWorkList(t, pending) ? <Body muted testID="previous-user-list">{pendingWorkList(t, pending)}</Body> : null}
      </Card>
      <Body muted>{t('previousUser.hint')}</Body>
      {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
      <InlineError message={error} />
    </Screen>
  );
}
