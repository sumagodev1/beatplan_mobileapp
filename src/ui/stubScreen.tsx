/**
 * PHASE10 N.2: a navigation entry whose screen lands in a later step of this phase. Gated exactly like the final
 * screen (module + permission), with the standard header and an empty state — never a crash or a blank page.
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useApp } from '../core/app';
import { isNavScreenAllowed, APP_SCREENS } from './navItems';
import { Empty, Screen, ScreenHeader } from './components';
import { goHome, ModuleGate } from './moduleGate';
import { AllowedGate } from './permissionGate';
import type { ModuleKey } from '../core/modules';

export function StubScreen({ navKey }: { navKey: string }) {
  const { t } = useTranslation();
  const allowed = useApp((s) => isNavScreenAllowed(navKey, s.bootstrap));
  const entry = APP_SCREENS[navKey]!;
  const title = t(entry.labelKey);
  const body = (
    <AllowedGate allowed={allowed} title={title}>
      <Screen testID={`stub-${navKey}`} header={<ScreenHeader title={title} onBack={() => (router.canGoBack() ? router.back() : goHome())} />}>
        <Empty icon={entry.icon} message={t('common.comingSoon')} />
      </Screen>
    </AllowedGate>
  );
  return entry.module ? <ModuleGate module={entry.module as ModuleKey}>{body}</ModuleGate> : body;
}
