import { useEffect, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { trackingOf } from '../core/fieldwork/contract';
import { isModuleEnabled } from '../core/modules';
import { backgroundNeeded, requestPermission, usePermissions } from '../core/native/permissionStore';
import { KEYS, kv } from '../core/storage';
import { Body, Button, Card, IconChip, Row } from './components';
import { Icon } from './icons';
import { font, radius, shadow, spacing, TOUCH_MIN, useTheme } from './theme';

/** How long the in-app toast stays (ms). */
const TOAST_MS = 6000;

/**
 * PHASE10 §2.4: a notification that arrives while the app is in front shows here (no system banner). Tapping opens it
 * like a push (server check first); it closes by itself. No title / body in the push data (ids only): a short
 * generic text in the phone's language, the inbox has the full text.
 */
export function PushToast() {
  const { t } = useTranslation();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const toast = useApp((s) => s.pushToast);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => actions.dismissPushToast(), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: insets.top + spacing.sm, paddingHorizontal: spacing.md }}>
      <Pressable
        testID="push-toast"
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        accessibilityLabel={t('push.toast.title')}
        accessibilityHint={t('push.toast.openHint')}
        onPress={() => void actions.openPushToast()}
        style={[{ minHeight: TOUCH_MIN, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.lg, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border }, shadow(theme)]}
      >
        <Icon name="bell" size={20} color={theme.primary} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontWeight: '700', fontSize: font.md }}>{t('push.toast.title')}</Text>
          <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('push.toast.body')}</Text>
        </View>
        <Pressable testID="push-toast-close" accessibilityRole="button" accessibilityLabel={t('common.close')} hitSlop={12} onPress={() => actions.dismissPushToast()}>
          <Icon name="close" size={18} color={theme.textMuted} />
        </Pressable>
      </Pressable>
    </View>
  );
}

/**
 * PHASE10 §2.4: notification permission is asked on Home after sign-in, through this rationale card — never at cold
 * start. "Allow" shows the OS prompt (Android 13+ POST_NOTIFICATIONS) and registers the token; "Not now" hides it
 * (the permission centre and Settings still offer it).
 */
export function NotificationRationaleCard() {
  const { t } = useTranslation();
  const state = usePermissions((s) => s.rows.notifications?.display ?? null);
  const notice = useApp((s) => Platform.OS === 'android' && backgroundNeeded(s.trackingConfig ?? trackingOf(s.bootstrap)));
  const enabled = useApp((s) => s.session === 'signedIn' && isModuleEnabled(s.bootstrap?.modules, 'notifications')) || notice;
  const [done, setDone] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void kv.getItem(KEYS.pushRationaleDone).then((v) => live && setDone(v === '1'), () => live && setDone(false));
    return () => {
      live = false;
    };
  }, []);
  if (!enabled || done !== false || state !== 'undetermined') return null;
  const finish = async () => {
    setDone(true);
    await kv.setItem(KEYS.pushRationaleDone, '1');
  };
  return (
    <Card testID="home-push-rationale">
      <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
        <IconChip name="bell" tone="primary" />
        <View style={{ flex: 1, gap: spacing.xs }}>
          <Body style={{ fontWeight: '800' }}>{t('push.rationale.title')}</Body>
          {notice ? <Body muted testID="home-push-tracking">{t('perm.why.trackingNotice')}</Body> : null}
          <Body muted>{t('push.rationale.body')}</Body>
        </View>
      </Row>
      <Row style={{ gap: spacing.sm }}>
        <Button
          testID="home-push-allow"
          title={t('push.rationale.allow')}
          loading={busy}
          onPress={async () => {
            setBusy(true);
            try {
              await requestPermission('notifications');
              void actions.registerPushToken();
            } finally {
              setBusy(false);
              await finish();
            }
          }}
          style={{ flex: 1 }}
        />
        <Button testID="home-push-later" variant="secondary" title={t('push.rationale.later')} onPress={() => void finish()} style={{ flex: 1 }} />
      </Row>
    </Card>
  );
}
