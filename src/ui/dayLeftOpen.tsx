import { useTranslation } from 'react-i18next';
import { orgToday, useApp } from '../core/app';
import { addDays } from '../core/calendar';
import { Body, Card } from './components';

/** Phase 11: on the sign-in screens after a sign-out while checked in (that day and the next: it stays after midnight; nobody is named). */
export function DayLeftOpenNote() {
  const { t } = useTranslation();
  const date = useApp((s) => s.dayLeftOpen);
  const today = orgToday();
  if (!date || date > today || date < addDays(today, -1)) return null;
  return (
    <Card testID="day-left-open">
      <Body>{t('auth.dayLeftOpen')}</Body>
    </Card>
  );
}
