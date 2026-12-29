import { useTranslation } from 'react-i18next';
import { orgToday, useApp } from '../core/app';
import { Body, Card } from './components';

/** Phase 11: on the sign-in screens after a sign-out while checked in (only that day; nobody is named). */
export function DayLeftOpenNote() {
  const { t } = useTranslation();
  const date = useApp((s) => s.dayLeftOpen);
  if (!date || date !== orgToday()) return null;
  return (
    <Card testID="day-left-open">
      <Body>{t('auth.dayLeftOpen')}</Body>
    </Card>
  );
}
