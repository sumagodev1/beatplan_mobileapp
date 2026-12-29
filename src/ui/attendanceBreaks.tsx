/**
 * PHASE9 §3.3 breaks on the attendance screen, and the "day already closed" notice of a check-out / break sent for a
 * day the server had closed (automatic check-out) — shared by the attendance screen and the Sync centre.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions } from '../core/app';
import { breakMinutesOf, closedDayOp, type BreakState } from '../core/fieldwork/breaks';
import type { OutboxOperation } from '../core/sync/types';
import { formatDay, formatTime } from '../i18n';
import { Body, Button, Card, IconChip, Pill, Row } from './components';
import { spacing } from './theme';
import { useFrontInterval } from './useFrontInterval';

/** Re-renders every 30 s while a break runs (its minutes); `key` = the running break (a new one reads the clock at once). */
function useNow(active: boolean, key: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    return () => clearTimeout(first);
  }, [active, key]);
  useFrontInterval(() => setNow(Date.now()), 30_000, active);
  return now;
}

/**
 * The day's breaks: the running one with its time, the day's total, and the history. `canAct` = the person may mark
 * attendance and the day is open; `busy` is the screen's single action lock (double taps).
 */
export function BreaksCard({ state, canAct, checkedOut = false, busy, disabled, onStart, onEnd }: { state: BreakState; canAct: boolean; checkedOut?: boolean; busy: boolean; disabled?: boolean; onStart: () => void; onEnd: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const running = state.onBreakSince;
  const now = useNow(!!running, running);
  const today = formatDay(new Date(now), lang);
  const runningMin = running ? breakMinutesOf({ start: running, end: null }, now) : 0;
  const since = running
    ? formatDay(running, lang) !== today
      ? t('attendance.breakOnSinceDay', { time: formatTime(running, lang), date: formatDay(running, lang), minutes: runningMin })
      : t('attendance.breakOnSince', { time: formatTime(running, lang), minutes: runningMin })
    : null;
  return (
    <Card testID="attendance-breaks">
      <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
        <IconChip name="clock" size={40} tone={running ? 'warning' : undefined} />
        <View style={{ flex: 1, gap: 4 }}>
          <Body style={{ fontWeight: '700' }}>{t('attendance.breaksTitle')}</Body>
          {running ? (
            <View testID="attendance-break-running" accessible accessibilityLabel={`${t('attendance.breakOnTitle')}. ${since}`} style={{ gap: 2 }}>
              <Pill label={t('attendance.breakOnTitle')} tone="warning" />
              <Body testID="attendance-break-since">{since}</Body>
            </View>
          ) : null}
          <Body testID="attendance-break-total" muted>{t('attendance.breakTotal', { minutes: state.minutes })}</Body>
        </View>
      </Row>
      {state.history.length ? (
        state.history.map((b, i) => {
          const minutes = breakMinutesOf(b, now);
          const text = b.end
            ? t('attendance.breakRow', { from: formatTime(b.start, lang), to: formatTime(b.end, lang), minutes })
            : t('attendance.breakRowRunning', { from: formatTime(b.start, lang), minutes });
          return (
            <Body key={`${b.start}-${i}`} testID={`attendance-break-row-${i}`} muted>
              {[text, b.endedByCheckOut ? t('attendance.breakEndedByCheckOut') : null].filter(Boolean).join(' · ')}
            </Body>
          );
        })
      ) : (
        // Sim run 2 L5: break minutes known (from the server) without their times on this phone (new sign-in): said so,
        // never "no breaks" next to a break total.
        <Body testID="attendance-breaks-none" muted>{t(state.minutes > 0 ? 'attendance.breaksNoTimes' : 'attendance.breaksNone')}</Body>
      )}
      {state.pending ? <Body testID="attendance-break-waiting" muted>{t('attendance.breakWaiting')}</Body> : null}
      {/* Phase 11 B5: after the check-out nothing continues */}
      {checkedOut ? null : <Body testID="attendance-break-continues" muted>{t('attendance.breakContinues')}</Body>}
      {canAct ? (
        running ? (
          <Button testID="attendance-break-end" icon="clock" title={t('attendance.breakEnd')} loading={busy} disabled={disabled || busy} onPress={onEnd} />
        ) : (
          <Button testID="attendance-break-start" icon="clock" variant="secondary" title={t('attendance.breakStart')} loading={busy} disabled={disabled || busy} onPress={onStart} />
        )
      ) : null}
    </Card>
  );
}

/**
 * A check-out (or break) refused / in conflict because the server had already closed the day: says so, that nothing
 * more is needed, and clears it — only that change (review 2 #3: what waits on it goes on its own); works offline.
 */
export function ClosedDayNotice({ op, testID = 'op-day-closed' }: { op: OutboxOperation; testID?: string }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const closed = closedDayOp(op);
  if (!closed) return null;
  const clear = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await actions.clearClosedDayOp(op.operationId);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View testID={testID} style={{ gap: spacing.xs }}>
      <Body testID={`${testID}-text`}>{closed.auto && closed.at ? t('sync.dayClosedAuto', { time: formatTime(closed.at, i18n.language) }) : t('sync.dayClosed')}</Body>
      <Body testID={`${testID}-help`} muted>{t('sync.dayClosedHelp')}</Body>
      {failed ? <Body testID={`${testID}-failed`} muted>{t('errors.UNKNOWN')}</Body> : null}
      <Button testID={`${testID}-clear`} icon="check" title={t('sync.clearClosed')} variant="secondary" loading={busy} disabled={busy} onPress={() => void clear()} />
    </View>
  );
}
