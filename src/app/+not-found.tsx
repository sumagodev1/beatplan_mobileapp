import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Empty, Screen, ScreenHeader } from '../ui/components';

/**
 * Simulator low: an unknown link (old notification, mistyped deep link) shows a calm page in the person's language
 * with a way home, never the default English "Unmatched Route" page. The gatekeeper still decides where "home" is.
 */
export default function NotFound() {
  const { t } = useTranslation();
  const home = () => router.replace('/');
  return (
    <Screen testID="not-found-screen" header={<ScreenHeader title={t('notFound.title')} onBack={home} backTestID="not-found-back" />} scroll={false} padded={false}>
      <Empty icon="search" message={t('notFound.body')} action={{ title: t('notFound.home'), onPress: home }} />
    </Screen>
  );
}
