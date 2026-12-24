import { useEffect, useState } from 'react';
import { Redirect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View, Text } from 'react-native';
import { actions, useApp } from '../core/app';
import { KEYS, kv } from '../core/storage';
import { useTheme } from '../ui/theme';
import { Body, Button, Card, Screen, Title } from '../ui/components';
import { DatabaseResetOffer } from '../ui/databaseReset';

/** Splash: wait for the version gate, then route by language choice and session. */
export default function Splash() {
  const { t } = useTranslation();
  const theme = useTheme();
  const { gate, gateChecked, session, locked, authNotice, storageUnavailable, storageHint, storageAtSignIn } = useApp();
  const [langChosen, setLangChosen] = useState<boolean | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    kv.getItem(KEYS.language).then((v) => setLangChosen(!!v));
    const id = setTimeout(() => setTimedOut(true), 6000); // never block a field user on a slow network
    return () => clearTimeout(id);
  }, []);

  // Round 6 (4): the signed-in person's session could not be read now. Nothing was deleted; they may try again.
  if (storageUnavailable) {
    const retry = async () => {
      setRetrying(true);
      try {
        await actions.retryStart();
      } finally {
        setRetrying(false);
      }
    };
    return (
      <Screen testID="storage-unavailable">
        <Card>
          <Title>{t('storage.unavailableTitle')}</Title>
          <Body testID="storage-unavailable-body">{t(storageAtSignIn ? 'storage.atSignInBody' : 'storage.unavailableBody')}</Body>
          {storageHint ? <Body testID="storage-hint">{t('storage.repeatedHint')}</Body> : null}
          <Button testID="storage-retry" title={t('storage.retry')} loading={retrying} onPress={() => void retry()} />
        </Card>
        <DatabaseResetOffer />
      </Screen>
    );
  }
  if ((gateChecked || timedOut) && langChosen !== null) {
    if (gate?.kind === 'FORCE_UPDATE') return <Redirect href="/update-required" />;
    if (gate?.kind === 'MAINTENANCE') return <Redirect href="/maintenance" />;
    if (!langChosen) return <Redirect href="/language" />;
    if (authNotice) return <Redirect href="/account-state" />;
    if (session === 'signedIn' && locked) return <Redirect href="/unlock" />;
    // Review of e7b22d3 (2): a session that is not known yet (a start running) is never "signed out": it waits here.
    if (session !== 'unknown') return <Redirect href={session === 'signedIn' ? actions.nextRoute() : '/(auth)/org-code'} />;
  }
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.bg, gap: 12 }}>
      <Text style={{ fontSize: 30, fontWeight: '800', color: theme.primaryText }}>{t('common.appName')}</Text>
      <Text style={{ color: theme.textMuted }}>{t('gate.checking')}</Text>
    </View>
  );
}
