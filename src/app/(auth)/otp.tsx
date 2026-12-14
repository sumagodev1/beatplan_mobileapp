import { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { otpSchema, validate, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Screen, TextField, Title } from '../../ui/components';
import { useErrorText, useFieldError } from '../../ui/hooks';

export default function Otp() {
  const { t } = useTranslation();
  const { mobile = '', resend = '30' } = useLocalSearchParams<{ mobile: string; resend: string }>();
  const online = useApp((s) => s.online);
  const [otp, setOtp] = useState('');
  const [seconds, setSeconds] = useState(Number(resend) || 30);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  useEffect(() => {
    if (seconds <= 0) return;
    const id = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  async function submit(code = otp) {
    const v = validate(otpSchema, { otp: code });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      await actions.verifyOtp(mobile, v.data.otp);
      router.replace('/(app)/(tabs)');
    } catch (e) {
      setServerError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen testID="otp-screen">
      <Title>{t('auth.otpTitle')}</Title>
      <Body muted>{t('auth.otpSubtitle', { mobile: `+91 ${mobile}` })}</Body>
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
          if (v.length === 6) void submit(v);
        }}
        error={fieldError('otp') ?? serverError}
      />
      <Button testID="verify-otp" title={t('auth.verify')} onPress={() => submit()} loading={busy} disabled={!online} />
      <Button
        variant="ghost"
        title={seconds > 0 ? t('auth.resendIn', { seconds }) : t('auth.resend')}
        disabled={seconds > 0 || !online}
        onPress={async () => {
          try {
            const r = await actions.requestOtp(mobile);
            setSeconds(r.resendAfterSeconds);
          } catch (e) {
            setServerError(errorText(e));
          }
        }}
      />
    </Screen>
  );
}
