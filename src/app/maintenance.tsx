import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { localizedMessage } from '../core/version/versionPolicy';
import { Body, Button, Screen, Title } from '../ui/components';
import { InlineError } from '../ui/authComponents';
import { useErrorText } from '../ui/hooks';

export default function Maintenance() {
  const { t, i18n } = useTranslation();
  const gate = useApp((s) => s.gate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorText = useErrorText();
  const msg = gate?.kind === 'MAINTENANCE' ? localizedMessage(gate.message, i18n.language) : undefined;
  return (
    <Screen testID="maintenance-screen">
      <Title>{t('gate.maintenanceTitle')}</Title>
      <Body>{msg ?? t('gate.maintenanceBody')}</Body>
      <InlineError testID="maintenance-error" message={error} />
      <Button
        testID="maintenance-retry"
        title={t('gate.tryAgain')}
        loading={busy}
        onPress={async () => {
          setBusy(true);
          setError(null);
          try {
            const d = await actions.checkGate();
            if (d.kind !== 'MAINTENANCE' && d.kind !== 'FORCE_UPDATE') router.replace('/');
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      />
    </Screen>
  );
}
