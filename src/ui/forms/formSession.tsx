/**
 * PHASE10 §3.3 — one form being filled on the phone: schema + masters loaded once, values and captured files kept in
 * a draft (encrypted DB) that autosaves every 2 s and when the screen goes away, restored after an app kill (no data
 * loss). The engine decides validity; `errors` is what blocks sending.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { actions, repos } from '../../core/app';
import { evaluate, masterOptions, migrate } from '../../core/forms/engine';
import type { FormSchema, FormValues, MasterOption } from '../../core/forms/types';
import type { FilePurpose } from '../../core/fieldwork/contract';
import type { NewFileRef } from '../../core/fieldwork/files';
import { masterKeysOf } from './FormRenderer';
import type { FormFilesValue } from './mediaFields';

export const AUTOSAVE_MS = 2000;

/** Master options of every `master:` list a schema uses (offline masters dataset). */
export function useSchemaMasters(schema: FormSchema | null) {
  const [masters, setMasters] = useState<Record<string, MasterOption[]>>({});
  const keys = schema ? masterKeysOf(schema).join('|') : '';
  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: Record<string, MasterOption[]> = {};
      for (const k of keys.split('|').filter(Boolean)) out[k] = masterOptions(await repos.masters.list(k, { includeInactive: true }).catch(() => []));
      if (alive) setMasters(out);
    })();
    return () => {
      alive = false;
    };
  }, [keys]);
  return masters;
}

export function parseSchema(raw: unknown): FormSchema | null {
  try {
    return migrate(raw);
  } catch {
    return null;
  }
}

/**
 * Values + files of a form with autosave. `initial` seeds the values when no draft exists (an existing record's
 * data). `restored` says a draft was found (the screen tells the person).
 */
export function useFormSession(opts: { draftKey: string; initial: FormValues | null; purpose: FilePurpose; parentType: string; enabled: boolean }) {
  const { draftKey, initial, purpose, parentType, enabled } = opts;
  const [values, setValues] = useState<FormValues>({});
  const [files, setFiles] = useState<NewFileRef[]>([]);
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const dirty = useRef(false);
  const latest = useRef({ values, files });
  useEffect(() => {
    latest.current = { values, files };
  }, [values, files]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void (async () => {
      const draft = await actions.loadDraft(draftKey).catch(() => null);
      if (!alive) return;
      if (draft) {
        setValues(draft.values);
        setFiles(draft.files);
        setRestored(true);
      } else {
        setValues(initial ?? {});
      }
      setReady(true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per form; `initial` is the stored copy at open
  }, [draftKey, enabled]);

  const flush = useCallback(async () => {
    if (!dirty.current) return;
    dirty.current = false;
    await actions.saveDraft(draftKey, latest.current.values, latest.current.files).catch(() => undefined);
  }, [draftKey]);

  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => void flush(), AUTOSAVE_MS);
    return () => {
      clearInterval(timer);
      void flush();
    };
  }, [ready, flush]);

  const set = useCallback((key: string, v: unknown) => {
    dirty.current = true;
    setValues((cur) => ({ ...cur, [key]: v }));
  }, []);
  const fileCtx: FormFilesValue = useMemo(
    () => ({
      files,
      purpose,
      parentType,
      add: (f) => {
        dirty.current = true;
        setFiles((cur) => [...cur, f]);
      },
    }),
    [files, purpose, parentType],
  );
  const discard = useCallback(async () => {
    dirty.current = false;
    await actions.discardDraft(draftKey);
  }, [draftKey]);
  /** Stop autosaving (the record was queued: the action removed the draft). */
  const settle = useCallback(() => {
    dirty.current = false;
  }, []);
  return { values, set, setValues, files, fileCtx, ready, restored, flush, discard, settle };
}

/** Engine errors of the current values (the screen shows them all after a send attempt). */
export function formErrors(schema: FormSchema, values: FormValues, today: string, masters: Record<string, MasterOption[]>, data?: Record<string, unknown>) {
  return evaluate(schema, values, { today, masters, data }).errors;
}
