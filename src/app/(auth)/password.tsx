import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useApp } from '../../core/app';
import { Body, Button, Screen, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { PasswordSignInFields, usePasswordSignIn } from '../../ui/passwordSignIn';
import { env } from '../../config/env';

/**
 * MB-02: password sign-in as its own route. The login screen shows the same fields inline when "Password" is
 * chosen; this route stays for deep links and for the "password changed" notice after a reset.
 */
export default function PasswordLogin() {
  const { t } = useTranslation();
  const { notice } = useLocalSearchParams<{ notice?: string }>();
  const orgCode = useApp((s) => s.orgCode);
  const online = useApp((s) => s.online);
  const form = usePasswordSignIn();

  return (
    <Screen
      testID="password-screen"
      footer={<Button testID="password-sign-in" title={t('auth.signIn')} onPress={form.submit} loading={form.busy} disabled={!online} />}
    >
      <BrandMark />
      <Title>{t('auth.passwordTitle')}</Title>
      <Body muted>{t('auth.loginTitle', { org: orgCode ?? '' })}</Body>
      {notice === 'reset' ? <Body testID="reset-done">{t('auth.resetDone')}</Body> : null}
      <PasswordSignInFields form={form} />
      {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
      <InlineError message={form.serverError?.text ?? null} onRetry={form.serverError?.retryable && online ? form.submit : null} />
      <Button testID="forgot-password" title={t('auth.forgotPassword')} variant="ghost" onPress={() => router.push('/(auth)/forgot-password')} />
      <Button
        title={t('common.back')}
        variant="ghost"
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/(auth)/login'))}
      />
      {env.apiMode === 'mock' ? <Body muted>{t('auth.demoHintPassword')}</Body> : null}
    </Screen>
  );
}
