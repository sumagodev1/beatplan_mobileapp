import { useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatMobile } from '../../config/phone';
import { actions, useApp } from '../../core/app';
import { policyFailures } from '../../core/api/errorText';
import { ApiError, detailNumber } from '../../core/api/types';
import { makeResetPasswordSchema, validate, withoutField, type FieldErrors } from '../../validation/schemas';
import { resolvePasswordPolicy } from '../../validation/password';
import { Body, Button, Screen, TextField, Title } from '../../ui/components';
import { BrandMark, InlineError, PasswordField, PasswordRules } from '../../ui/authComponents';
import { formatMmSs, useCountdown, useErrorText, useFieldError } from '../../ui/hooks';
import { routeAuthError } from '../../ui/authFlow';

/** MB-03 step 2: code + new password with live policy hints. Success revokes all sessions server-side. */
export default function ResetPassword() {
  const { t } = useTranslation();
  const { mobile = '', resend = '0', expires = '0' } = useLocalSearchParams<{ mobile: string; resend: string; expires: string }>();
  const online = useApp((s) => s.online);
  const tenantPolicy = useApp((s) => s.passwordPolicy);
  const policy = useMemo(() => resolvePasswordPolicy(tenantPolicy), [tenantPolicy]);
  const schema = useMemo(() => makeResetPasswordSchema(policy), [policy]);
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resendIn, setResendIn] = useCountdown(Number(resend) || 0);
  const [expiresIn, setExpiresIn] = useCountdown(Number(expires) || 0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverRules, setServerRules] = useState<string[]>([]);
  const [serverError, setServerError] = useState<{ text: string; retryable: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [hadExpiry, setHadExpiry] = useState(Number(expires) > 0);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  const expired = hadExpiry && expiresIn <= 0;

  async function submit() {
    if (expired) return;
    const v = validate(schema, { otp, newPassword, confirmPassword });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setServerRules([]);
    setBusy(true);
    try {
      await actions.resetPassword(mobile, v.data.otp, v.data.newPassword);
      router.replace({ pathname: '/(auth)/password', params: { notice: 'reset' } });
    } catch (e) {
      setServerRules(policyFailures(e));
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: e instanceof ApiError && e.retryable && e.code !== 'RATE_LIMITED' });
    } finally {
      setBusy(false);
    }
  }

  async function resendCode() {
    setServerError(null);
    setResent(false);
    setResending(true);
    try {
      const r = await actions.forgotPassword(mobile);
      setResendIn(r.resendAfterSeconds);
      setExpiresIn(r.expiresInSeconds ?? 0);
      setHadExpiry((r.expiresInSeconds ?? 0) > 0);
      setOtp('');
      setResent(true);
    } catch (e) {
      const wait = detailNumber(e, 'retryAfterSeconds');
      if (wait) setResendIn(wait);
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: false });
    } finally {
      setResending(false);
    }
  }

  return (
    <Screen
      testID="reset-screen"
      footer={<Button testID="reset-submit" title={t('auth.resetSubmit')} onPress={submit} loading={busy} disabled={!online || expired} />}
    >
      <BrandMark />
      <Title>{t('auth.resetTitle')}</Title>
      <Body muted>{t('auth.resetSubtitle', { mobile: formatMobile(mobile) })}</Body>
      <TextField
        testID="reset-otp-input"
        label={t('auth.codeLabel')}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={6}
        value={otp}
        onChangeText={(v) => {
          setOtp(v);
          setErrors((e) => withoutField(e, 'otp'));
        }}
        error={fieldError('otp')}
      />
      {hadExpiry ? (
        <Body muted testID="reset-expiry">{expired ? t('auth.codeExpired') : t('auth.expiresIn', { time: formatMmSs(expiresIn) })}</Body>
      ) : null}
      {resent ? (
        <Body testID="reset-code-resent" muted>
          {t('auth.codeResent')}
        </Body>
      ) : null}
      <PasswordField
        testID="new-password-input"
        label={t('auth.newPasswordLabel')}
        textContentType="newPassword"
        autoComplete="new-password"
        value={newPassword}
        onChangeText={(v) => {
          setNewPassword(v);
          // the confirmation is checked against it: its message goes too
          setErrors((e) => withoutField(e, 'newPassword', 'confirmPassword'));
        }}
        error={fieldError('newPassword')}
      />
      <PasswordRules password={newPassword} policy={policy} highlight={serverRules} />
      <PasswordField
        testID="confirm-password-input"
        label={t('auth.confirmPasswordLabel')}
        textContentType="newPassword"
        autoComplete="new-password"
        value={confirmPassword}
        onChangeText={(v) => {
          setConfirmPassword(v);
          setErrors((e) => withoutField(e, 'confirmPassword'));
        }}
        onSubmitEditing={submit}
        error={fieldError('confirmPassword')}
      />
      {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
      <InlineError message={serverError?.text ?? null} onRetry={serverError?.retryable && online ? submit : null} />
      <Button
        testID="reset-resend"
        variant="ghost"
        title={resendIn > 0 ? t('auth.resendIn', { seconds: resendIn }) : t('auth.resend')}
        disabled={resendIn > 0 || !online}
        loading={resending}
        onPress={resendCode}
      />
    </Screen>
  );
}
