import { customerSchema, mobileSchema, orgCodeSchema, otpSchema, validate, visitCompleteSchema, visitMissedSchema } from '../validation/schemas';

describe('validation', () => {
  it('org code: uppercases, 3–20 chars', () => {
    expect(validate(orgCodeSchema, { orgCode: ' demo ' })).toEqual({ ok: true, data: { orgCode: 'DEMO' } });
    expect(validate(orgCodeSchema, { orgCode: '' })).toMatchObject({ ok: false, errors: { orgCode: { key: 'validation.required' } } });
    expect(validate(orgCodeSchema, { orgCode: 'a!' })).toMatchObject({ ok: false, errors: { orgCode: { key: 'validation.orgCode' } } });
  });
  it('mobile: Indian 10-digit, strips +91 and spaces', () => {
    expect(validate(mobileSchema, { mobile: '+91 98765 43210' })).toEqual({ ok: true, data: { mobile: '9876543210' } });
    expect(validate(mobileSchema, { mobile: '919876543210' })).toEqual({ ok: true, data: { mobile: '9876543210' } });
    expect(validate(mobileSchema, { mobile: '1234567890' })).toMatchObject({ ok: false, errors: { mobile: { key: 'validation.mobile' } } });
  });
  it('otp: exactly 6 digits', () => {
    expect(validate(otpSchema, { otp: '123456' }).ok).toBe(true);
    expect(validate(otpSchema, { otp: '12345' }).ok).toBe(false);
    expect(validate(otpSchema, { otp: '12a456' }).ok).toBe(false);
  });
  it('customer: name required, phone optional but valid, category required', () => {
    const ok = validate(customerSchema, { name: ' Shree Kirana ', phone: '', category: 'A', address: '  ', lat: null, lng: null });
    expect(ok).toEqual({ ok: true, data: { name: 'Shree Kirana', phone: null, category: 'A', address: null, lat: null, lng: null, email: null, taxId: null, city: null, pincode: null } });
    const bad = validate(customerSchema, { name: 'A', phone: '123', category: '' });
    expect(bad).toMatchObject({ ok: false, errors: { name: { key: 'validation.nameLength' }, phone: { key: 'validation.phone' }, category: { key: 'validation.required' } } });
  });
  it('customer address max length reports the limit', () => {
    const r = validate(customerSchema, { name: 'Valid', category: 'A', address: 'x'.repeat(251) });
    expect(r).toMatchObject({ ok: false, errors: { address: { key: 'validation.maxLength', params: { max: 250 } } } });
  });
  it('visit outcome OTHER requires notes', () => {
    expect(validate(visitCompleteSchema, { outcome: 'ORDER', notes: '' })).toEqual({ ok: true, data: { outcome: 'ORDER', notes: null } });
    expect(validate(visitCompleteSchema, { outcome: 'OTHER', notes: '' })).toMatchObject({ ok: false, errors: { notes: { key: 'validation.notesRequiredForOther' } } });
    expect(validate(visitCompleteSchema, { outcome: '', notes: '' })).toMatchObject({ ok: false, errors: { outcome: { key: 'validation.required' } } });
    expect(validate(visitMissedSchema, { reason: 'OTHER', notes: 'Road blocked' }).ok).toBe(true);
    expect(validate(visitMissedSchema, { reason: 'OTHER', notes: '' })).toMatchObject({ ok: false, errors: { notes: { key: 'validation.remarkRequired' } } });
  });
});
