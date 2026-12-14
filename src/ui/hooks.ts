import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '../core/app';
import { ApiError } from '../core/api/types';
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
  const { t } = useTranslation();
  return (e: unknown) => {
    const code = e instanceof ApiError ? e.code : 'UNKNOWN';
    const key = `errors.${code}`;
    const text = t(key);
    return text === key ? t('errors.UNKNOWN') : text;
  };
}

export function useFieldError(errors: FieldErrors) {
  const { t } = useTranslation();
  return (field: string) => (errors[field] ? t(errors[field]!.key, errors[field]!.params) : null);
}
