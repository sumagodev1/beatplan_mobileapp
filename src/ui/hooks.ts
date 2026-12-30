import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '../core/app';
import { describeError } from '../core/api/errorText';
import { formatDate, formatMonth, formatTime, webContext } from '../i18n';
import type { FieldErrors } from '../validation/schemas';

/** Loads local data and reloads whenever local data changes (dataVersion) — offline-first. */
export function useLocalQuery<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const dataVersion = useApp((s) => s.dataVersion);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const depsKey = JSON.stringify(deps);
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>({ data: null, loading: true, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    loadRef
      .current()
      .then((data) => alive && setState({ data, loading: false, error: null }))
      .catch((e) => alive && setState((s) => ({ ...s, loading: false, error: String(e?.message ?? e) })));
    return () => {
      alive = false;
    };
  }, [dataVersion, depsKey, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}

export function useErrorText() {
  const { t, i18n } = useTranslation();
  return (e: unknown) => {
    const { key, params } = describeError(e);
    // Simulator run L2: calendar days the server names (DAY_CLOSED, OPEN_DAY_EXISTS …) in the organization's format.
    // `month` (YYYY-MM) by its name: a leave year reads "2026-27" and must stay as it is.
    // Security audit 3 A2: moments (ISO date-times) as the organization's clock time.
    const shown = params
      ? Object.fromEntries(Object.entries(params).map(([k, v]) => [k, k === 'month' && typeof v === 'string' ? formatMonth(v, i18n.language) : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDate(v, i18n.language) : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? formatTime(v, i18n.language) : v]))
      : params;
    const text = t(key, { ...shown, ...webContext() });
    return text === key ? t('errors.UNKNOWN') : text;
  };
}

export function useFieldError(errors: FieldErrors) {
  const { t } = useTranslation();
  return (field: string) => (errors[field] ? t(errors[field]!.key, errors[field]!.params) : null);
}

/** Countdown in whole seconds (server-driven timers: OTP resend / expiry). */
export function useCountdown(initialSeconds: number) {
  const [seconds, setSeconds] = useState(Math.max(0, Math.floor(initialSeconds)));
  useEffect(() => {
    if (seconds <= 0) return;
    const id = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);
  return [seconds, setSeconds] as const;
}

export function formatMmSs(total: number) {
  const s = Math.max(0, Math.floor(total));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
