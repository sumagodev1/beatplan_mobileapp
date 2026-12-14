import { makeResetPasswordSchema, passwordLoginSchema, profileConfirmSchema, validate } from '../validation/schemas';
import { activeRules, DEFAULT_PASSWORD_POLICY, failedRules, resolvePasswordPolicy } from '../validation/password';

describe('password login schema', () => {
  it('requires identifier and password with i18n keys', () => {
    expect(validate(passwordLoginSchema, { identifier: ' ', password: '' })).toEqual({
      ok: false,
      errors: { identifier: { key: 'validation.identifier', params: {} }, password: { key: 'validation.passwordRequired', params: {} } },
    });
  });
  it('normalises a phone number but keeps employee code / e-mail as typed', () => {
    expect(validate(passwordLoginSchema, { identifier: '+91 98765-43210', password: 'x' })).toMatchObject({ ok: true, data: { identifier: '9876543210' } });
    expect(validate(passwordLoginSchema, { identifier: ' EMP-0001 ', password: 'x' })).toMatchObject({ ok: true, data: { identifier: 'EMP-0001' } });
    expect(validate(passwordLoginSchema, { identifier: 'a@b.in', password: 'x' })).toMatchObject({ ok: true, data: { identifier: 'a@b.in' } });
  });
  it('never trims the password', () => {
    expect(validate(passwordLoginSchema, { identifier: 'x', password: ' pw ' })).toMatchObject({ ok: true, data: { password: ' pw ' } });
  });
});

describe('password policy', () => {
  it('default mirrors the backend default (min 8, upper, lower, digit)', () => {
    expect(activeRules(DEFAULT_PASSWORD_POLICY)).toEqual(['minLength', 'upper', 'lower', 'digit']);
    expect(failedRules('Demo@1234', DEFAULT_PASSWORD_POLICY)).toEqual([]);
    expect(failedRules('demo', DEFAULT_PASSWORD_POLICY)).toEqual(['minLength', 'upper', 'digit']);
  });
  it('tenant policy from the server overrides the default', () => {
    const p = resolvePasswordPolicy({ minLength: 12, special: true });
    expect(failedRules('Demo12345678', p)).toEqual(['special']);
    expect(failedRules('Demo@1234', p)).toEqual(['minLength']);
  });
});

describe('reset password schema', () => {
  const schema = makeResetPasswordSchema();
  it('accepts a valid code and matching strong password', () => {
    expect(validate(schema, { otp: '123456', newPassword: 'Newpass1', confirmPassword: 'Newpass1' }).ok).toBe(true);
  });
  it('reports otp, policy and mismatch errors as i18n keys', () => {
    const r = validate(schema, { otp: '12', newPassword: 'weak', confirmPassword: 'weak' });
    expect(r).toMatchObject({ ok: false, errors: { otp: { key: 'validation.otp' }, newPassword: { key: 'validation.passwordPolicy' } } });
    const m = validate(schema, { otp: '123456', newPassword: 'Newpass1', confirmPassword: 'Newpass2' });
    expect(m).toMatchObject({ ok: false, errors: { confirmPassword: { key: 'validation.passwordMismatch' } } });
  });
  it('uses the tenant policy it is built with', () => {
    const strict = makeResetPasswordSchema(resolvePasswordPolicy({ special: true }));
    expect(validate(strict, { otp: '123456', newPassword: 'Newpass1', confirmPassword: 'Newpass1' }).ok).toBe(false);
  });
});

describe('profile confirmation schema (MB-05)', () => {
  it('trims name, lower-cases e-mail, allows empty e-mail', () => {
    expect(validate(profileConfirmSchema, { name: ' Rahul Patil ', email: ' Rahul@Demo.Local ' })).toEqual({ ok: true, data: { name: 'Rahul Patil', email: 'rahul@demo.local' } });
    expect(validate(profileConfirmSchema, { name: 'Rahul', email: '' })).toEqual({ ok: true, data: { name: 'Rahul', email: null } });
  });
  it('rejects bad name and e-mail with i18n keys', () => {
    expect(validate(profileConfirmSchema, { name: 'R', email: 'nope' })).toMatchObject({
      ok: false,
      errors: { name: { key: 'validation.nameLength' }, email: { key: 'validation.email' } },
    });
  });
});
