import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatMobile } from '../../config/phone';
import { actions, useApp } from '../../core/app';
import { ApiError, detailNumber } from '../../core/api/types';
import { keepsTypedInput } from '../../core/api/errorText';
import { otpSchema, validate, withoutField, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Screen, TextField, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { formatMmSs, useCountdown, useErrorText, useFieldError } from '../../ui/hooks';
import { goAfterSignIn, routeAuthError } from '../../ui/authFlow';

/** MB-01 OTP step. Resend and expiry timers come from the server (resendAfterSeconds / expiresInSeconds / retryAfterSeconds). */
export default function Otp() {
  const { t } = useTranslation();
  const { mobile = '', resend = '0', expires = '0' } = useLocalSearchParams<{ mobile: string; resend: string; expires: string }>();
  const online = useApp((s) => s.online);
  const [otp, setOtp] = useState('');
  const [resendIn, setResendIn] = useCountdown(Number(resend) || 0);
  const [expiresIn, setExpiresIn] = useCountdown(Number(expires) || 0);
  const [hadExpiry, setHadExpiry] = useState(Number(expires) > 0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<{ text: string; retryable: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  async function submit(code = otp) {
    const v = validate(otpSchema, { otp: code });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      await actions.verifyOtp(mobile, v.data.otp);
      goAfterSignIn();
    } catch (e) {
      // backend eebae7e: the server busy (or no connection) keeps the code for the next try
      if (!keepsTypedInput(e)) setOtp('');
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: e instanceof ApiError && e.retryable && e.code !== 'RATE_LIMITED' });
    } finally {
      setBusy(false);
    }
  }

  async function resendOtp() {
    setServerError(null);
    setResending(true);
    try {
      const r = await actions.resendOtp(mobile);
      setResendIn(r.resendAfterSeconds);
      setExpiresIn(r.expiresInSeconds ?? 0);
      setHadExpiry((r.expiresInSeconds ?? 0) > 0);
    } catch (e) {
      // Server says "too soon": follow its timer instead of ours.
      const wait = detailNumber(e, 'retryAfterSeconds');
      if (wait) setResendIn(wait);
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: false });
    } finally {
      setResending(false);
    }
  }

  const expired = hadExpiry && expiresIn <= 0;
  return (
    <Screen testID="otp-screen">
      <BrandMark />
      <Title>{t('auth.otpTitle')}</Title>
      <Body muted>{t('auth.otpSubtitle', { mobile: formatMobile(mobile) })}</Body>
      <TextField
        testID="otp-input"
        label={t('auth.otpTitle')}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={6}
        value={otp}
        onChangeText={(v) => {
          setOtp(v);
          setErrors((e) => withoutField(e, 'otp'));
          if (v.length === 6 && !expired) void submit(v);
        }}
        error={fieldError('otp')}
      />
      {hadExpiry ? (
        <Body muted testID="otp-expiry">{expired ? t('auth.codeExpired') : t('auth.expiresIn', { time: formatMmSs(expiresIn) })}</Body>
      ) : null}
      <InlineError message={serverError?.text ?? null} onRetry={serverError?.retryable && online ? () => submit() : null} />
      <Button testID="verify-otp" title={t('auth.verify')} onPress={() => submit()} loading={busy} disabled={!online || expired} />
      <Button
        testID="resend-otp"
        variant="ghost"
        title={resendIn > 0 ? t('auth.resendIn', { seconds: resendIn }) : t('auth.resend')}
        disabled={resendIn > 0 || !online}
        loading={resending}
        onPress={resendOtp}
      />
    </Screen>
  );
}
