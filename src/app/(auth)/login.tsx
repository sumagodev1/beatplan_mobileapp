import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import type { LoginMethod } from '../../core/api/contracts';
import { ApiError } from '../../core/api/types';
import { mobileSchema, validate, withoutField, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Choice, Screen, TextField, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { DatabaseResetOffer } from '../../ui/databaseReset';
import { DayLeftOpenNote } from '../../ui/dayLeftOpen';
import { useErrorText, useFieldError } from '../../ui/hooks';
import { routeAuthError } from '../../ui/authFlow';
import { PasswordSignInFields, usePasswordSignIn } from '../../ui/passwordSignIn';
import { env } from '../../config/env';

/** MB-01: sign-in entry. Offers OTP and/or password exactly as the tenant policy (discover.loginMethods) allows. */
export default function Login() {
  const { t } = useTranslation();
  const orgCode = useApp((s) => s.orgCode);
  const online = useApp((s) => s.online);
  const methods = useApp((s) => s.loginMethods);
  const [method, setMethod] = useState<LoginMethod>(methods.includes('OTP') ? 'OTP' : 'PASSWORD');
  const [mobile, setMobile] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<{ text: string; retryable: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();
  const pw = usePasswordSignIn();

  async function sendOtp() {
    const v = validate(mobileSchema, { mobile });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      const res = await actions.requestOtp(v.data.mobile);
      router.push({
        pathname: '/(auth)/otp',
        params: { mobile: v.data.mobile, resend: String(res.resendAfterSeconds), expires: String(res.expiresInSeconds ?? 0) },
      });
    } catch (e) {
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: e instanceof ApiError && e.retryable });
    } finally {
      setBusy(false);
    }
  }

  const both = methods.includes('OTP') && methods.includes('PASSWORD');
  const footer =
    method === 'OTP' ? (
      <Button testID="send-otp" title={t('auth.sendOtp')} onPress={sendOtp} loading={busy} disabled={!online} />
    ) : (
      <Button testID="password-sign-in" title={t('auth.signIn')} onPress={pw.submit} loading={pw.busy} disabled={!online} />
    );
  return (
    <Screen testID="login-screen" footer={footer}>
      <BrandMark />
      <DatabaseResetOffer />
      <DayLeftOpenNote />
      <Title>{t('auth.loginTitle', { org: orgCode ?? '' })}</Title>
      {both ? (
        <Choice
          label={t('auth.methodLabel')}
          testIDPrefix="method"
          value={method}
          onChange={(v) => setMethod(v as LoginMethod)}
          options={[
            { value: 'OTP', label: t('auth.methodOtp') },
            { value: 'PASSWORD', label: t('auth.methodPassword') },
          ]}
        />
      ) : null}

      {method === 'OTP' ? (
        <>
          <TextField
            testID="mobile-input"
            label={t('auth.mobileLabel')}
            placeholder={t('auth.mobilePlaceholder')}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            maxLength={14}
            value={mobile}
            onChangeText={(v) => {
              setMobile(v);
              setErrors((e) => withoutField(e, 'mobile'));
            }}
            onSubmitEditing={sendOtp}
            error={fieldError('mobile')}
          />
          {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
          <InlineError message={serverError?.text ?? null} onRetry={serverError?.retryable && online ? sendOtp : null} />
        </>
      ) : (
        <>
          <PasswordSignInFields form={pw} />
          {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
          <InlineError message={pw.serverError?.text ?? null} onRetry={pw.serverError?.retryable && online ? pw.submit : null} />
          <Button testID="forgot-password" title={t('auth.forgotPassword')} variant="ghost" onPress={() => router.push('/(auth)/forgot-password')} />
        </>
      )}
      <Button testID="change-org" title={t('auth.changeOrg')} variant="ghost" onPress={() => router.replace('/(auth)/org-code')} />
      {env.apiMode === 'mock' ? <Body muted>{method === 'OTP' ? t('auth.demoHint') : t('auth.demoHintPassword')}</Body> : null}
    </Screen>
  );
}
