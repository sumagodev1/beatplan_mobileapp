import { useState } from 'react';
import { Image, Pressable, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { PasswordPolicy } from '../core/api/contracts';
import { activeRules, passesRule } from '../validation/password';
import { Button } from './components';
import { Icon } from './icons';
import { font, radius, spacing, TOUCH_MIN, useBranding, useTheme } from './theme';
import { brandMarkContent, LOGO_PLATE } from './branding';

/** Password input with a show/hide toggle (MB-02). Text is never auto-corrected or auto-capitalised. */
export function PasswordField({ label, error, testID, ...rest }: TextInputProps & { label: string; error?: string | null; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ fontSize: font.sm, fontWeight: '700', color: t.text }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderRadius: radius.md, borderColor: error ? t.danger : focused ? t.primary : t.border, backgroundColor: t.surface }}>
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          placeholderTextColor={t.textMuted}
          secureTextEntry={!visible}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          style={{ flex: 1, minHeight: 54, paddingHorizontal: spacing.lg, fontSize: font.md, color: t.text }}
          {...rest}
          onFocus={(e) => {
            setFocused(true);
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            rest.onBlur?.(e);
          }}
        />
        <Pressable
          testID={testID ? `${testID}-toggle` : undefined}
          accessibilityRole="button"
          accessibilityLabel={visible ? tr('auth.hidePassword') : tr('auth.showPassword')}
          onPress={() => setVisible((v) => !v)}
          style={{ minHeight: TOUCH_MIN, minWidth: TOUCH_MIN, paddingHorizontal: spacing.md, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ color: t.primaryText, fontWeight: '700' }}>{visible ? tr('auth.hide') : tr('auth.show')}</Text>
        </Pressable>
      </View>
      {error ? <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );
}

/** Live checklist of the tenant password rules (hints; the server is authoritative). */
export function PasswordRules({ password, policy, highlight = [] }: { password: string; policy: PasswordPolicy; highlight?: string[] }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: spacing.xs }} testID="password-rules" accessibilityLabel={tr('auth.policyTitle')}>
      <Text style={{ fontSize: font.sm, fontWeight: '600', color: t.text }}>{tr('auth.policyTitle')}</Text>
      {activeRules(policy).map((rule) => {
        const ok = passesRule(password, rule, policy);
        const flagged = highlight.includes(rule);
        return (
          <View
            key={rule}
            testID={`rule-${rule}-${ok ? 'ok' : 'todo'}`}
            accessible
            accessibilityLabel={`${tr(`passwordRule.${rule}`, { count: policy.minLength })}: ${ok ? tr('passwordRule.met') : tr('passwordRule.notMet')}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}
          >
            <Icon name={ok ? 'check' : 'circle'} size={16} color={ok ? t.success : flagged ? t.danger : t.textMuted} />
            <Text style={{ fontSize: font.sm, color: ok ? t.success : flagged ? t.danger : t.textMuted }}>{tr(`passwordRule.${rule}`, { count: policy.minLength })}</Text>
          </View>
        );
      })}
    </View>
  );
}

/** Inline server error; retryable errors (network, timeout, rate limit) get a Retry button. */
export function InlineError({ message, onRetry, testID = 'inline-error' }: { message: string | null; onRetry?: (() => void) | null; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (!message) return null;
  return (
    <View testID={testID} accessibilityRole="alert" style={{ backgroundColor: t.dangerBg, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm }}>
      <Text style={{ color: t.danger, fontSize: font.sm, fontWeight: '600' }}>{message}</Text>
      {onRetry ? <Button testID={`${testID}-retry`} title={tr('common.retry')} variant="secondary" onPress={onRetry} /> : null}
    </View>
  );
}

/**
 * Small brand row at the top of sign-in screens: the organization's logo (from /auth/discover branding, once the
 * org code is known) or the tinted rounded-square mark, plus the organization's app name or "Beatplan".
 * A logo that fails to load falls back to the mark. `neutral` (org-code screen) always shows the product brand.
 */
export function BrandMark({ neutral = false }: { neutral?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const branding = useBranding();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { logo, name } = brandMarkContent(branding, { neutral, failedUrl, productName: tr('common.appName') });
  return (
    // One element for screen readers: the organization's app name (or the product name) is read out (M-L3).
    <View
      testID="brand-row"
      accessible
      accessibilityRole="header"
      accessibilityLabel={name}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}
    >
      {logo ? (
        // White plate in both themes so dark or transparent logos stay visible (M-L2).
        <View
          testID="brand-logo-plate"
          style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: LOGO_PLATE, padding: 4, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' }}
        >
          <Image
            testID="brand-logo"
            source={{ uri: logo }}
            onError={() => setFailedUrl(logo)}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
            style={{ width: '100%', height: '100%' }}
          />
        </View>
      ) : (
        <View testID="brand-mark" style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: t.hero, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="route" size={22} color={t.onHero} />
        </View>
      )}
      <Text testID="brand-name" numberOfLines={1} style={{ flexShrink: 1, color: t.primaryText, fontSize: font.lg, fontWeight: '800' }}>{name}</Text>
    </View>
  );
}
