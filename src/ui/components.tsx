import { type ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type TextInputProps, type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { font, radius, spacing, TOUCH_MIN, useTheme } from './theme';
import { useApp } from '../core/app';
import type { SyncStatus } from '../core/sync/types';

export function Screen({ children, scroll = true, edges = ['top'], testID }: { children: ReactNode; scroll?: boolean; edges?: Edge[]; testID?: string }) {
  const t = useTheme();
  const body = scroll ? (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  ) : (
    <View style={{ flex: 1, padding: spacing.lg, gap: spacing.md }}>{children}</View>
  );
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }} edges={edges} testID={testID}>
      <OfflineBanner />
      {body}
    </SafeAreaView>
  );
}

export function OfflineBanner() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const online = useApp((s) => s.online);
  if (online) return null;
  return (
    <View accessibilityRole="alert" testID="offline-banner" style={{ backgroundColor: t.warningBg, padding: spacing.md }}>
      <Text style={{ color: t.warning, fontSize: font.sm, fontWeight: '600' }}>{tr('network.offline')}</Text>
    </View>
  );
}

export function Title({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text accessibilityRole="header" style={{ fontSize: font.xl, fontWeight: '700', color: t.text }}>{children}</Text>;
}
export function Body({ children, muted, style, testID }: { children: ReactNode; muted?: boolean; style?: object; testID?: string }) {
  const t = useTheme();
  return <Text testID={testID} style={[{ fontSize: font.md, color: muted ? t.textMuted : t.text, lineHeight: 22 }, style]}>{children}</Text>;
}

type ButtonProps = {
  title: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean; loading?: boolean; testID?: string; style?: ViewStyle; accessibilityHint?: string;
};
export function Button({ title, onPress, variant = 'primary', disabled, loading, testID, style, accessibilityHint }: ButtonProps) {
  const t = useTheme();
  const bg = { primary: t.primary, secondary: t.surface, danger: t.danger, ghost: 'transparent' }[variant];
  const fg = variant === 'primary' || variant === 'danger' ? t.onPrimary : variant === 'ghost' ? t.primary : t.text;
  const inactive = disabled || loading;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: inactive ? 0.5 : pressed ? 0.85 : 1 },
        variant === 'secondary' && { borderWidth: 1, borderColor: t.border },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontSize: font.md, lineHeight: font.md * 1.4, fontWeight: '700', textAlign: 'center' }}>{title}</Text>}
    </Pressable>
  );
}

export function TextField({ label, error, testID, ...rest }: TextInputProps & { label: string; error?: string | null; testID?: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ fontSize: font.sm, fontWeight: '600', color: t.text }}>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        placeholderTextColor={t.textMuted}
        style={[styles.input, { borderColor: error ? t.danger : t.border, color: t.text, backgroundColor: t.surface }]}
        {...rest}
      />
      {error ? <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );
}

export function Card({ children, onPress, testID, accessibilityLabel }: { children: ReactNode; onPress?: () => void; testID?: string; accessibilityLabel?: string }) {
  const t = useTheme();
  const style = { backgroundColor: t.surface, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm, borderWidth: 1, borderColor: t.border };
  if (!onPress) return <View style={style} testID={testID}>{children}</View>;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={({ pressed }) => [style, { minHeight: TOUCH_MIN, opacity: pressed ? 0.9 : 1 }]}>
      {children}
    </Pressable>
  );
}

export function Pill({ label, tone = 'neutral', testID }: { label: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'primary'; testID?: string }) {
  const t = useTheme();
  const map = {
    neutral: [t.neutralBg, t.textMuted], success: [t.successBg, t.success], warning: [t.warningBg, t.warning],
    danger: [t.dangerBg, t.danger], info: [t.infoBg, t.info], primary: [t.primaryBg, t.primary],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <View testID={testID} style={{ backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2, alignSelf: 'flex-start' }}>
      <Text style={{ color: fg, fontSize: font.xs, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}

const SYNC_TONE: Record<SyncStatus, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  NOT_SYNCED: 'neutral', QUEUED: 'warning', SYNCING: 'info', SYNCED: 'success', FAILED: 'danger', CONFLICT: 'danger', BLOCKED_BY_POLICY: 'danger',
};
/** Per-item sync badge (colour + text, never colour alone). */
export function SyncBadge({ status }: { status: SyncStatus }) {
  const { t } = useTranslation();
  return <Pill testID={`sync-${status}`} label={`${status === 'SYNCED' ? '✓' : status === 'QUEUED' ? '⏳' : status === 'SYNCING' ? '↻' : '!'} ${t(`status.${status}`)}`} tone={SYNC_TONE[status]} />;
}

export function Loading() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={styles.center} accessibilityLabel={tr('common.loading')}>
      <ActivityIndicator size="large" color={t.primary} />
      <Text style={{ color: t.textMuted }}>{tr('common.loading')}</Text>
    </View>
  );
}
export function Empty({ message }: { message: string }) {
  const t = useTheme();
  return (
    <View style={styles.center} testID="empty-state">
      <Text style={{ fontSize: 36 }}>📭</Text>
      <Text style={{ color: t.textMuted, fontSize: font.md, textAlign: 'center' }}>{message}</Text>
    </View>
  );
}
export function ErrorView({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={styles.center} accessibilityRole="alert" testID="error-state">
      <Text style={{ color: t.danger, fontSize: font.md, textAlign: 'center' }}>{message}</Text>
      {onRetry ? <Button title={tr('common.retry')} onPress={onRetry} variant="secondary" /> : null}
    </View>
  );
}

/** Single-choice chips for tenant masters (large targets, works one-handed). */
export function Choice({ label, options, value, onChange, error, testIDPrefix }: {
  label: string; options: { value: string; label: string }[]; value: string | null; onChange: (v: string) => void; error?: string | null; testIDPrefix?: string;
}) {
  const t = useTheme();
  return (
    <View style={{ gap: spacing.xs }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text style={{ fontSize: font.sm, fontWeight: '600', color: t.text }}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={o.value}
              testID={testIDPrefix ? `${testIDPrefix}-${o.value}` : undefined}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={o.label}
              onPress={() => onChange(o.value)}
              style={{
                minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: radius.pill,
                borderWidth: 1.5, borderColor: selected ? t.primary : t.border, backgroundColor: selected ? t.primaryBg : t.surface,
              }}
            >
              <Text style={{ color: selected ? t.primary : t.text, fontWeight: selected ? '700' : '500' }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  button: { minHeight: TOUCH_MIN, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  input: { minHeight: TOUCH_MIN, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, fontSize: font.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl, minHeight: 200 },
});
