import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { askLater, mayAskNow } from '../core/tracking/routeSharing';
import { Body, Button, Card, Row } from './components';
import { Icon } from './icons';
import { font, spacing, useTheme } from './theme';

/** Home: the open question "may my route go to Google". "Later" hides it for some days; Settings always has it. */
export function RouteSharingCard() {
  const { t } = useTranslation();
  const theme = useTheme();
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    void mayAskNow().then((v) => live && setShow(v));
    return () => {
      live = false;
    };
  }, []);
  if (!show) return null;
  return (
    <View style={{ gap: spacing.xs }}>
      <Card testID="home-route-sharing" onPress={() => router.push('/(app)/route-sharing')} accessibilityLabel={`${t('routeSharing.title')}. ${t('routeSharing.homeHint')}`}>
        <Row style={{ justifyContent: 'space-between' }}>
          <View style={{ flex: 1 }}>
            <Body style={{ fontWeight: '700' }}>{t('routeSharing.title')}</Body>
            <Body muted style={{ fontSize: font.sm }}>{t('routeSharing.homeHint')}</Body>
          </View>
          <Icon name="chevronRight" size={16} color={theme.textMuted} />
        </Row>
      </Card>
      <Button
        testID="home-route-later"
        variant="ghost"
        title={t('routeSharing.later')}
        onPress={() => {
          setShow(false);
          void askLater().catch(() => undefined);
        }}
      />
    </View>
  );
}
