import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { orgCodeSchema, validate, withoutField, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Screen, TextField, Title } from '../../ui/components';
import { useErrorText, useFieldError } from '../../ui/hooks';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { DayLeftOpenNote } from '../../ui/dayLeftOpen';
import { ApiError } from '../../core/api/types';
import { env } from '../../config/env';

export default function OrgCode() {
  const { t } = useTranslation();
  const online = useApp((s) => s.online);
  const [orgCode, setOrgCode] = useState(useApp.getState().orgCode ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<{ text: string; retryable: boolean } | null>(null);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  async function submit() {
    const v = validate(orgCodeSchema, { orgCode });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      await actions.discover(v.data.orgCode);
      router.push('/(auth)/login');
    } catch (e) {
      setServerError({ text: errorText(e), retryable: e instanceof ApiError && e.retryable });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen testID="org-code-screen">
      <BrandMark neutral />
      <DayLeftOpenNote />
      <Body muted>{t('auth.welcome')}</Body>
      <Title>{t('auth.orgTitle')}</Title>
      <Body muted>{t('auth.orgSubtitle')}</Body>
      <TextField
        testID="org-code-input"
        label={t('auth.orgTitle')}
        placeholder={t('auth.orgPlaceholder')}
        autoCapitalize="characters"
        autoCorrect={false}
        value={orgCode}
        onChangeText={(v) => {
          setOrgCode(v);
          setErrors((e) => withoutField(e, 'orgCode'));
        }}
        onSubmitEditing={submit}
        returnKeyType="next"
        error={fieldError('orgCode')}
      />
      {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
      <InlineError message={serverError?.text ?? null} onRetry={serverError?.retryable && online ? submit : null} />
      <Button testID="org-code-continue" title={t('common.continue')} onPress={submit} loading={busy} disabled={!online} />
      <Button title={t('profile.language')} variant="ghost" onPress={() => router.push('/language')} />
      {env.apiMode === 'mock' ? <Body muted>{t('auth.demoHint')}</Body> : null}
      {env.apiMode === 'mock' ? (
        <Button testID="open-dev-tools" title={t('profile.openDevTools')} variant="ghost" onPress={() => router.push('/dev-tools')} />
      ) : null}
    </Screen>
  );
}
