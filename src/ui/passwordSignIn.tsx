import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { actions } from '../core/app';
import { ApiError } from '../core/api/types';
import { keepsTypedInput } from '../core/api/errorText';
import { passwordLoginSchema, validate, withoutField, type FieldErrors } from '../validation/schemas';
import { TextField } from './components';
import { PasswordField } from './authComponents';
import { useErrorText, useFieldError } from './hooks';
import { goAfterSignIn, routeAuthError } from './authFlow';

/**
 * MB-02 password sign-in state + submit, shared by the login screen (password chosen inline) and the
 * /(auth)/password route (deep links, "password changed" notice after a reset).
 */
export function usePasswordSignIn() {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<{ text: string; retryable: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  async function submit() {
    const v = validate(passwordLoginSchema, { identifier, password });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      await actions.passwordLogin(v.data.identifier, v.data.password);
      setPassword('');
      goAfterSignIn();
    } catch (e) {
      // backend eebae7e: the server busy (or no connection) keeps the password for the next try
      if (!keepsTypedInput(e)) setPassword('');
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: e instanceof ApiError && e.retryable });
    } finally {
      setBusy(false);
    }
  }

  // Release test 230ef76: a field's message goes as soon as that field changes (not only at the next attempt)
  const changeIdentifier = (v: string) => {
    setIdentifier(v);
    setErrors((e) => withoutField(e, 'identifier'));
  };
  const changePassword = (v: string) => {
    setPassword(v);
    setErrors((e) => withoutField(e, 'password'));
  };
  return { identifier, setIdentifier: changeIdentifier, password, setPassword: changePassword, fieldError, serverError, busy, submit };
}

export type PasswordSignIn = ReturnType<typeof usePasswordSignIn>;

/** Identifier + password inputs (testIDs identifier-input / password-input are used by Maestro). */
export function PasswordSignInFields({ form }: { form: PasswordSignIn }) {
  const { t } = useTranslation();
  return (
    <>
      <TextField
        testID="identifier-input"
        label={t('auth.identifierLabel')}
        placeholder={t('auth.identifierPlaceholder')}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="username"
        autoComplete="username"
        value={form.identifier}
        onChangeText={form.setIdentifier}
        returnKeyType="next"
        error={form.fieldError('identifier')}
      />
      <PasswordField
        testID="password-input"
        label={t('auth.passwordLabel')}
        textContentType="password"
        autoComplete="current-password"
        value={form.password}
        onChangeText={form.setPassword}
        onSubmitEditing={form.submit}
        returnKeyType="go"
        error={form.fieldError('password')}
      />
    </>
  );
}
