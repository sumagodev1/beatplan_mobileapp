import { Alert, Linking, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { openDirections } from '../core/map/navigate';
import { hasPosition } from '../core/map/provider';
import { Button, HeaderButton } from './components';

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
