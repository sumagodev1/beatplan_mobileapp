import { useEffect } from 'react';
import { AppState } from 'react-native';
import { Redirect, Stack, usePathname, useSegments, useUnstableGlobalHref } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import Splash from '../index';
import { rememberLockedScreen } from '../../ui/gateRoute';
import { refreshPermissions, usePermissions } from '../../core/native/permissionStore';

/** PHASE10 §2.7: re-check device permissions on every return to the front; a change is reported by the heartbeat. */
function usePermissionWatch(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const check = async () => {
      const before = usePermissions.getState().revoked.length;
      await refreshPermissions().catch(() => undefined);
      if (usePermissions.getState().revoked.length !== before) void actions.heartbeat(true);
    };
    void check();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void check();
    });
    return () => sub.remove();
  }, [active]);
}

export default function AppLayout() {
  const { t } = useTranslation();
  const session = useApp((s) => s.session);
  const locked = useApp((s) => s.locked);
  const needsProfileConfirm = useApp((s) => s.needsProfileConfirm);
  const storageUnavailable = useApp((s) => s.storageUnavailable);
  const segments = useSegments() as string[];
  const pathname = usePathname();
  // Review of da06dd6 (1): the whole href (query parameters too: /customer-new?id=c7 is that record's edit screen)
  const href = useUnstableGlobalHref();
  usePermissionWatch(session === 'signedIn' && !locked && !storageUnavailable);
  // Review of e7b22d3 (1): only a known, signed-in session renders anything here. The stored session could not be
  // read (or is not known yet): the splash's message right here — a link into the app never passes the lock that way.
  // Review of 5f6e767 (2): not a redirect to "/", which is this group's own path ((tabs)) and never ended.
  if (storageUnavailable || session === 'unknown') return <Splash />;
  if (session === 'signedOut') return <Redirect href="/(auth)/org-code" />;
  // Nothing behind the lock is rendered (no flash of tenant data).
  if (locked) {
    rememberLockedScreen(pathname === '/' ? null : href); // F8: opened again after the unlock (a link from outside, or where the person was)
    return <Redirect href="/unlock" />;
  }
  // MB-05: the one-time confirmation cannot be skipped by deep links / back navigation.
  if (needsProfileConfirm && segments[1] !== 'profile-confirm') return <Redirect href="/(app)/profile-confirm" />;
  return (
    // every screen here draws its own header; one that is not listed below must not get a second one with its route name
    <Stack screenOptions={{ headerBackTitle: t('common.back'), headerShown: false }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="profile-confirm" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen name="biometric-setup" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen name="location-disclosure" options={{ headerShown: false, gestureEnabled: false }} />
      {/* These screens draw their own brand header (ScreenHeader with a round back button). */}
      <Stack.Screen name="route-sharing" options={{ headerShown: false }} />
      <Stack.Screen name="visit/[id]" options={{ title: t('visit.title'), headerShown: false }} />
      <Stack.Screen name="attendance/index" options={{ title: t('attendance.title'), headerShown: false }} />
      <Stack.Screen name="customer-new" options={{ title: t('customers.newTitle'), headerShown: false }} />
      <Stack.Screen name="customer/[id]" options={{ title: t('customers.detailTitle'), headerShown: false }} />
      <Stack.Screen name="approvals/index" options={{ title: t('approvals.title'), headerShown: false }} />
      <Stack.Screen name="approvals/[id]" options={{ title: t('approvals.detailTitle'), headerShown: false }} />
      <Stack.Screen name="approvals/delegations" options={{ title: t('approvals.delegations.title'), headerShown: false }} />
      <Stack.Screen name="targets" options={{ title: t('targets.title'), headerShown: false }} />
      <Stack.Screen name="plans" options={{ title: t('plan.weekTitle'), headerShown: false }} />
      <Stack.Screen name="plan-change" options={{ title: t('plan.change.title'), headerShown: false }} />
      <Stack.Screen name="day-plan" options={{ headerShown: false }} />
      <Stack.Screen name="issues/index" options={{ title: t('issues.title'), headerShown: false }} />
      <Stack.Screen name="issues/[id]" options={{ title: t('issues.detailTitle'), headerShown: false }} />
      <Stack.Screen name="notifications" options={{ title: t('notifications.title'), headerShown: false }} />
      <Stack.Screen name="permissions" options={{ title: t('perm.title'), headerShown: false }} />
      {/* PHASE10 §11.1 drawer screens + their detail / form screens (own ScreenHeader). */}
      <Stack.Screen name="tasks/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="expenses/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="leave/new" options={{ headerShown: false }} />
      <Stack.Screen name="attendance/day" options={{ headerShown: false }} />
      <Stack.Screen name="attendance/history" options={{ headerShown: false }} />
      <Stack.Screen name="attendance/correction/new" options={{ headerShown: false }} />
      <Stack.Screen name="tasks/index" options={{ headerShown: false }} />
      <Stack.Screen name="expenses/index" options={{ headerShown: false }} />
      <Stack.Screen name="leave/index" options={{ headerShown: false }} />
      <Stack.Screen name="records/index" options={{ headerShown: false }} />
      <Stack.Screen name="form-submissions" options={{ headerShown: false }} />
      <Stack.Screen name="forms/index" options={{ headerShown: false }} />
      <Stack.Screen name="forms/[key]" options={{ headerShown: false }} />
      <Stack.Screen name="field-start" options={{ headerShown: false }} />
      <Stack.Screen name="records/[entity]/index" options={{ headerShown: false }} />
      <Stack.Screen name="records/[entity]/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="records/[entity]/edit" options={{ headerShown: false }} />
      <Stack.Screen name="team/exceptions" options={{ headerShown: false }} />
      <Stack.Screen name="team/tasks" options={{ headerShown: false }} />
      <Stack.Screen name="team/member/[userId]" options={{ headerShown: false }} />
      <Stack.Screen name="team/timeline/[userId]" options={{ headerShown: false }} />
      <Stack.Screen name="team/map" options={{ headerShown: false }} />
      <Stack.Screen name="team/absent" options={{ headerShown: false }} />
      <Stack.Screen name="team/exception/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="team/replanning/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="team/task/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="team/task-new" options={{ headerShown: false }} />
      <Stack.Screen name="map" options={{ headerShown: false }} />
      <Stack.Screen name="activity" options={{ headerShown: false }} />
      <Stack.Screen name="settings" options={{ headerShown: false }} />
    </Stack>
  );
}
