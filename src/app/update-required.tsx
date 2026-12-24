import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { unsyncedTotal } from '../core/sync/types';
import { env } from '../config/env';
import { Body, Button, Card, Screen, Title } from '../ui/components';

/** Hard block. No back navigation, no dismiss. Unsynced data stays safe in the encrypted DB. */
export default function UpdateRequired() {
  const { t } = useTranslation();
  const gate = useApp((s) => s.gate);
  // Sim run 2 L4: everything that has not reached the server — operations, waiting task comments and files.
  const ops = useApp((s) => unsyncedTotal(s.counts));
  const files = useApp((s) => s.fileCounts.pending + s.fileCounts.failed);
  const [comments, setComments] = useState(0);
  useEffect(() => {
    let alive = true;
    void actions.queuedComments().then((c) => alive && setComments(c.length), () => undefined);
    return () => {
      alive = false;
    };
  }, [ops]);
  const pending = ops + files + comments;
  const info = gate?.kind === 'FORCE_UPDATE' ? gate : null;
  const [checking, setChecking] = useState(false);
  // Simulator M2: "Check again" asks the server; the gatekeeper leaves this screen when the block is lifted (also on
  // every return to the foreground).
  const recheck = async () => {
    setChecking(true);
    try {
      await actions.checkGate();
    } finally {
      setChecking(false);
    }
  };
  const body =
    info?.reason === 'BLOCKED_BUILD'
      ? t('gate.blockedBody')
      : info?.latestVersionName
        ? t('gate.forceBody', { version: info.latestVersionName })
        : t('gate.forceBodyNoVersion');
  return (
    <Screen testID="force-update-screen">
      <Title>{t('gate.forceTitle')}</Title>
      <Body>{body}</Body>
      {pending > 0 ? (
        <Card>
          <Body>{t('gate.pendingWarning', { count: pending })}</Body>
        </Card>
      ) : null}
      {/* Simulator M3: only the store address the server gave (no address of our own). */}
      {info?.storeUrl ? (
        <Button testID="update-now" title={t('gate.updateNow')} onPress={() => void Linking.openURL(info.storeUrl)} />
      ) : (
        <Body testID="update-store-unknown" muted>{t('gate.storeUnknown')}</Body>
      )}
      <Button testID="update-recheck" variant="secondary" icon="refresh" title={t('gate.checkAgain')} loading={checking} onPress={() => void recheck()} />
      <Body muted>{t('gate.currentBuild', { version: env.appVersion, build: env.buildNumber })}</Body>
      {env.apiMode === 'mock' ? (
        // Dev-only escape hatch for the mock server; never rendered against the live backend.
        <Button
          testID="dev-reset-policy"
          variant="ghost"
          title={t('profile.resetPolicy')}
          onPress={async () => {
            const d = await actions.setMockPolicy(null);
            if (d.kind !== 'FORCE_UPDATE') router.replace('/');
          }}
        />
      ) : null}
    </Screen>
  );
}
