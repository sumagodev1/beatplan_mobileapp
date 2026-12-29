import type { ReactNode } from 'react';
import { Alert, Linking, Platform, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { openDirections } from '../core/map/navigate';
import { hasPosition } from '../core/map/provider';
import { Button, HeaderButton, Row } from './components';
import { spacing } from './theme';

type Place = { name?: string | null; lat: number | null; lng: number | null };

/**
 * "Navigate": opens the phone's map app with the way to the customer. Nothing is drawn without a saved position (the
 * screen says that itself). `compact` = the round button beside a card in a list.
 */
export function NavigateButton({ to, compact, testID = 'navigate' }: { to: Place | null | undefined; compact?: boolean; testID?: string }) {
  const { t } = useTranslation();
  const name = to?.name;
  if (!to || !hasPosition(to)) return null;
  const go = async () => {
    if (!(await openDirections(to, Platform.OS, (url) => Linking.openURL(url)))) Alert.alert(t('navigate.failedTitle'), t('navigate.failedBody'));
  };
  if (compact) return <HeaderButton testID={testID} tone="surface" icon="navigate" label={name ? t('navigate.to', { name }) : t('navigate.action')} onPress={() => void go()} />;
  return <Button testID={testID} variant="secondary" icon="navigate" title={t('navigate.action')} onPress={() => void go()} />;
}

/** Narrower than this (dp), or text larger than this scale, the round button goes under the card instead of beside it. */
export const BESIDE_MIN_WIDTH = 360;
export const BESIDE_MAX_FONT_SCALE = 1.3;

/**
 * Review of 29774f4: a card of a list with its Navigate button. Beside the card where there is room; on a narrow phone
 * (320 dp) or with large text the card keeps the whole width and the button goes under it (full width), so the
 * customer's name is never squeezed. Outside the card either way: a screen reader hears the card as one button.
 */
export function WithNavigate({ children, to, testID }: { children: ReactNode; to: Place | null | undefined; testID: string }) {
  const { width, fontScale } = useWindowDimensions();
  if (!to || !hasPosition(to)) return <>{children}</>;
  if (width >= BESIDE_MIN_WIDTH && fontScale <= BESIDE_MAX_FONT_SCALE) {
    return (
      <Row style={{ gap: spacing.sm }}>
        <View style={{ flex: 1 }}>{children}</View>
        <NavigateButton compact testID={testID} to={to} />
      </Row>
    );
  }
  return (
    <View testID={`${testID}-stacked`} style={{ gap: spacing.xs }}>
      {children}
      <NavigateButton testID={testID} to={to} />
    </View>
  );
}
