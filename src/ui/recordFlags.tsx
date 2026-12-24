import { useTranslation } from 'react-i18next';
import { isKnownFlag } from '../core/fieldwork/flags';
import { Pill, Row } from './components';

/** Server flags of a visit / attendance day as readable pills (labels via i18n `flags.*`; unknown codes: "Marked for review"). */
export function RecordFlags({ flags, testID }: { flags: readonly string[]; testID?: string }) {
  const { t } = useTranslation();
  if (!flags.length) return null;
  return (
    <Row testID={testID} style={{ flexWrap: 'wrap' }}>
      {flags.map((f) => (
        <Pill key={f} testID={`flag-${f}`} tone="warning" icon="flag" label={isKnownFlag(f) ? t(`flags.${f}`) : t('flags.OTHER')} />
      ))}
    </Row>
  );
}
