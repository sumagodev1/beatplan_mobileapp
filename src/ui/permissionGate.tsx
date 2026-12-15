import { useEffect, useRef, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useApp } from '../core/app';
import { can, needsLocationDisclosure, type Capability } from '../core/authz';
import { goHome } from './moduleGate';
import { BODY_LINE_HEIGHT, Button, Screen, ScreenHeader } from './components';
import { Icon } from './icons';
import { font, spacing, useTheme } from './theme';

/** Does the signed-in user's role allow this capability? (PHASE4_CONTRACT §7; unknown permission set → yes) */
export function useCan(cap: Capability): boolean {
  return useApp((s) => can(s.bootstrap, cap));
}

/**
 * Wraps a screen that needs a permission (PHASE4_CONTRACT §7).
 * - Permission removed while the screen is open (bootstrap refresh after an authzVersion change) → back to Home.
 * - Screen opened without the permission (deep link, old notification) → a clear "no access" state.
 */
export function PermissionGate({ capability, title, children }: { capability: Capability; title: string; children: ReactNode }) {
  const allowed = useCan(capability);
  return <AllowedGate allowed={allowed} title={title}>{children}</AllowedGate>;
}

/** Same as PermissionGate for a check that is not a field capability (e.g. the approvals inbox any-of set). */
export function AllowedGate({ allowed, title, children }: { allowed: boolean; title: string; children: ReactNode }) {
  const wasAllowed = useRef(allowed);
  useEffect(() => {
    if (wasAllowed.current && !allowed) goHome();
    wasAllowed.current = allowed;
  }, [allowed]);
  if (!allowed) return <PermissionDenied title={title} />;
  return <>{children}</>;
}

export function PermissionDenied({ title }: { title: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <Screen testID="permission-denied" header={<ScreenHeader title={title} onBack={goHome} backTestID="permission-denied-back" />}>
      <View accessible accessibilityRole="alert" accessibilityLabel={`${t('authz.deniedTitle')}. ${t('authz.deniedBody')}`} style={{ alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl }}>
        <View style={{ width: 76, height: 76, borderRadius: 26, backgroundColor: theme.neutralBg, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="lock" size={32} color={theme.textMuted} />
        </View>
        <Text style={{ color: theme.text, fontSize: font.lg, fontWeight: '800', textAlign: 'center' }}>{t('authz.deniedTitle')}</Text>
        <Text style={{ color: theme.textMuted, fontSize: font.md, lineHeight: BODY_LINE_HEIGHT, textAlign: 'center' }}>{t('authz.deniedBody')}</Text>
      </View>
      <Button testID="permission-denied-home" icon="home" title={t('modules.goHome')} onPress={goHome} />
    </Screen>
  );
}

/**
 * Field actions (attendance, visit check-in / outcome, new customer) need the accepted location disclosure.
 * Returns a runner: until it is accepted, the disclosure screen opens instead of the action. Viewing and syncing
 * already-saved work are never blocked.
 */
export function useFieldAction() {
  const mustAccept = useApp((s) => needsLocationDisclosure(s.bootstrap));
  return <T,>(fn: () => T): T | undefined => {
    if (mustAccept) {
      // Continued after "I agree" (no second tap on the action); dropped on "Not now".
      pendingFieldAction = fn;
      router.push({ pathname: '/(app)/location-disclosure', params: { from: 'action' } });
      return undefined;
    }
    return fn();
  };
}

/** The field action that opened the disclosure, waiting for the user's agreement (one at a time). */
let pendingFieldAction: (() => unknown) | null = null;

/** Takes (and clears) the field action waiting for the disclosure. */
export function takePendingFieldAction(): (() => unknown) | null {
  const fn = pendingFieldAction;
  pendingFieldAction = null;
  return fn;
}
