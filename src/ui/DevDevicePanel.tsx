/**
 * PHASE10 §1 #10 — Developer tools (mock mode only): the simulated device. Switches the native layer to the mock
 * adapters and drives them: permission states (incl. approximate / blocked), camera cancel, a push being opened and
 * background samples.
 */
import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { env } from '../config/env';
import { KEYS, kv } from '../core/storage';
import { isSimulatedDevice, native, selectionReason, setSimulatedDevice } from '../core/native/registry';
import type { MockAdapters } from '../core/native/mocks';
import type { DeviceCapability, PermissionStatus } from '../core/native/types';
import { refreshPermissions } from '../core/native/permissionStore';
import { Body, Button, Card, Row } from './components';
import { actions } from '../core/app';

const CYCLE: PermissionStatus[] = [
  { state: 'granted', canAskAgain: true, scope: 'whenInUse', precise: true },
  { state: 'reduced', canAskAgain: true, scope: 'whenInUse', precise: false },
  { state: 'denied', canAskAgain: true },
  { state: 'blocked', canAskAgain: false },
  { state: 'undetermined', canAskAgain: true },
];
const CAPS: DeviceCapability[] = ['location', 'backgroundLocation', 'camera', 'photos', 'notifications'];

export function DevDevicePanel() {
  const { t } = useTranslation();
  const [on, setOn] = useState(isSimulatedDevice());
  const [, setTick] = useState(0);
  const [states, setStates] = useState<Partial<Record<DeviceCapability, string>>>({});
  useEffect(() => {
    void (async () => {
      const next: Partial<Record<DeviceCapability, string>> = {};
      for (const c of CAPS) next[c] = (await native().permissions.status(c)).state;
      setStates(next);
    })();
  }, [on]);
  if (env.apiMode !== 'mock') return null;
  const n = native();
  const mock = n.kind === 'mock' ? (n as MockAdapters) : null;

  async function toggle(v: boolean) {
    setOn(v);
    setSimulatedDevice(v);
    await kv.setItem(KEYS.devSimulatedDevice, v ? '1' : '0');
    await refreshPermissions();
  }
  async function cycle(cap: DeviceCapability) {
    if (!mock) return;
    const cur = (await mock.permissions.status(cap)).state;
    const idx = CYCLE.findIndex((s) => s.state === cur);
    const next = CYCLE[(idx + 1) % CYCLE.length]!;
    const status: PermissionStatus = cap === 'location' ? next : { state: next.state === 'reduced' ? 'limited' : next.state, canAskAgain: next.canAskAgain };
    mock.permissions.set(cap, status);
    setStates((s) => ({ ...s, [cap]: status.state }));
    await refreshPermissions();
    setTick((x) => x + 1);
  }

  return (
    <Card testID="dev-device">
      <Row>
        <Body style={{ flex: 1, fontWeight: '700' }}>{t('profile.devDevice')}</Body>
        <Switch testID="toggle-simulated-device" value={on} onValueChange={(v) => void toggle(v)} accessibilityLabel={t('profile.devDevice')} />
      </Row>
      <Body muted>{t('profile.devDeviceHint')}</Body>
      <Body muted testID="dev-device-kind">{t('profile.devDeviceKind', { kind: n.kind, reason: selectionReason })}</Body>
      {mock ? (
        <View style={{ gap: 8 }}>
          {CAPS.map((c) => (
            <Button key={c} testID={`sim-perm-${c}`} variant="secondary" title={t('profile.devPermState', { capability: t(`perm.cap.${c}`), state: states[c] ?? '…' })} onPress={() => void cycle(c)} />
          ))}
          <Button testID="sim-camera-cancel" variant="secondary" title={t('profile.devCameraCancel')} onPress={() => mock.camera.cancelNext()} />
          <Button testID="sim-push-open" variant="secondary" title={t('profile.devPushOpen')} onPress={() => void actions.startPush().then(() => mock.push.simulateOpen({ v: 1, kind: 'notification', notificationId: null, eventCode: 'DEV_SAMPLE', route: 'notifications', params: {} }))} />
          <Button testID="sim-bg-samples" variant="secondary" title={t('profile.devBgSamples')} onPress={() => void mock.background.emitSamples(5)} />
        </View>
      ) : null}
    </Card>
  );
}
