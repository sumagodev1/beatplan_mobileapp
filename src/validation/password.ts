import type { PasswordPolicy } from '../core/api/contracts';

/**
 * Password rules shared by the client-side hints/validation and the mock server.
 * The tenant's policy comes from the server (`discover.passwordPolicy` when present); this default
 * mirrors the backend seed default (PHASE2_CONTRACT §3) and is only used when the server sends none.
 * The server is always authoritative (PASSWORD_POLICY_FAILED).
 */
export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minLength: 8,
  upper: true,
  lower: true,
  digit: true,
  special: false,
};

export type PasswordRule = 'minLength' | 'upper' | 'lower' | 'digit' | 'special';

export function resolvePasswordPolicy(p?: Partial<PasswordPolicy> | null): PasswordPolicy {
  return { ...DEFAULT_PASSWORD_POLICY, ...(p ?? {}) };
}

/** The rules that apply under a policy, in display order. */
export function activeRules(policy: PasswordPolicy): PasswordRule[] {
  const rules: PasswordRule[] = ['minLength'];
  if (policy.upper) rules.push('upper');
  if (policy.lower) rules.push('lower');
  if (policy.digit) rules.push('digit');
  if (policy.special) rules.push('special');
  return rules;
}

export function passesRule(password: string, rule: PasswordRule, policy: PasswordPolicy): boolean {
  switch (rule) {
    case 'minLength':
      return password.length >= policy.minLength;
    case 'upper':
      return /[A-Z]/.test(password);
    case 'lower':
      return /[a-z]/.test(password);
    case 'digit':
      return /\d/.test(password);
    case 'special':
      return /[^A-Za-z0-9]/.test(password);
  }
}

export function failedRules(password: string, policy: PasswordPolicy): PasswordRule[] {
  return activeRules(policy).filter((r) => !passesRule(password, r, policy));
}

export function isPasswordRule(v: unknown): v is PasswordRule {
  return v === 'minLength' || v === 'upper' || v === 'lower' || v === 'digit' || v === 'special';
}
