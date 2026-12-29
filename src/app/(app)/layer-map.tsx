import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useOrgToday } from '../../core/app';
import { Screen, ScreenHeader } from '../../ui/components';
import { LayerMap } from '../../ui/map/LayerMap';
import { goHome } from '../../ui/moduleGate';

/**
 * PHASE11 §7.2 / §10 / P3: map layers of a day — own, or a person of the caller's scope (from the calendar). Each layer
 * is checked on the server (key, module, scope); the screen asks for none itself.
 */
export default function LayerMapRoute() {
  const { t } = useTranslation();
  const today = useOrgToday();
  const { date, userId, name } = useLocalSearchParams<{ date?: string; userId?: string; name?: string }>();
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
  const person = typeof userId === 'string' && userId ? userId : null;
  return (
    <Screen
      testID="layer-map-screen"
      scroll={false}
      padded={false}
      header={<ScreenHeader title={t('layerMap.title')} subtitle={person && typeof name === 'string' ? name : null} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="layer-map-back" />}
    >
      <LayerMap date={day} userId={person} />
    </Screen>
  );
}
