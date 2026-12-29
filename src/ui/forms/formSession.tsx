/**
 * PHASE10 §3.3 — one form being filled on the phone: schema + masters loaded once, values and captured files kept in
 * a draft (encrypted DB) that autosaves every 2 s and when the screen goes away, restored after an app kill (no data
 * loss). The engine decides validity; `errors` is what blocks sending.
 */
import { AppState } from 'react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { actions, repos, type DraftBase } from '../../core/app';
import { evaluate, masterOptions, migrate } from '../../core/forms/engine';
import type { FormSchema, FormValues, MasterOption } from '../../core/forms/types';
import type { FilePurpose } from '../../core/fieldwork/contract';
import type { NewFileRef } from '../../core/fieldwork/files';
import { masterKeysOf } from './FormRenderer';
import { localize } from './formText';
import type { FormFilesValue } from './mediaFields';
import { useFrontInterval } from '../useFrontInterval';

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

/** A form field's label in the language (the key when it has none); null when the schema has no such field. */
export function fieldLabelOf(schema: FormSchema | null | undefined, key: string, lang: string): string | null {
  const f = schema?.fields?.find((x) => x.key === key);
  return f ? localize(f.labels, lang) || f.key : null;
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
/** `legacyKey`: where an older build kept this draft — read when `draftKey` has none, then saved under `draftKey`. */
export function useFormSession(opts: { draftKey: string; initial: FormValues | null; purpose: FilePurpose; parentType: string; enabled: boolean; version?: number | null; legacyKey?: string }) {
  const { draftKey, initial, purpose, parentType, enabled } = opts;
  /** Review M4: the stored copy this edit started from (a restored draft keeps its own). */
  const base = useRef<DraftBase | null>(null);
  const [staleBase, setStaleBase] = useState(false);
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
      const own = await actions.loadDraft(draftKey).catch(() => null);
      const legacy = !own && opts.legacyKey ? await actions.loadDraft(opts.legacyKey).catch(() => null) : null;
      const draft = own ?? legacy;
      if (!alive) return;
      const current: DraftBase | null = opts.version !== undefined ? { version: opts.version, values: initial ?? {} } : null;
      if (draft) {
        setValues(draft.values);
        setFiles(draft.files);
        setRestored(true);
        // A draft from before this field existed has no base: the current copy is the best we know.
        base.current = draft.base ?? current;
        setStaleBase(!!current && !!draft.base && draft.base.version !== current.version);
        if (legacy) dirty.current = true; // moved to the new key by the next autosave
      } else {
        setValues(initial ?? {});
        base.current = current;
      }
      setReady(true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per form; `initial` is the stored copy at open
  }, [draftKey, enabled]);

  // Review M17: `dirty` is cleared only once the save worked (a failed save is retried on the next tick), and an
  // edit made while a save runs keeps it dirty.
  const edits = useRef(0);
  const flush = useCallback(async () => {
    if (!dirty.current) return;
    const at = edits.current;
    try {
      await actions.saveDraft(draftKey, latest.current.values, latest.current.files, base.current);
      if (edits.current === at) dirty.current = false;
    } catch {
      // stays dirty
    }
  }, [draftKey]);

  useEffect(() => {
    if (!ready) return;
    // Android report 1 (seen once): a choice made less than AUTOSAVE_MS before the app was swiped away was not in the
    // draft. Leaving the app (recents, home, screen off) saves at once.
    const away = AppState.addEventListener('change', (st) => {
      if (st !== 'active') void flush();
    });
    return () => {
      away.remove();
      void flush();
    };
  }, [ready, flush]);

  // behind the screen only while the save at leaving has not worked
  useFrontInterval(flush, AUTOSAVE_MS, ready, () => dirty.current);

  const set = useCallback((key: string, v: unknown) => {
    dirty.current = true;
    edits.current++;
    setValues((cur) => ({ ...cur, [key]: v }));
  }, []);
  const fileCtx: FormFilesValue = useMemo(
    () => ({
      files,
      purpose,
      parentType,
      add: (f) => {
        dirty.current = true;
        edits.current++;
        setFiles((cur) => [...cur, f]);
      },
    }),
    [files, purpose, parentType],
  );
  const discard = useCallback(async () => {
    dirty.current = false;
    await actions.discardDraft(draftKey);
    if (opts.legacyKey) await actions.discardDraft(opts.legacyKey).catch(() => undefined);
  }, [draftKey, opts.legacyKey]);
  /** Stop autosaving (the record was queued: the action removed the draft). */
  const settle = useCallback(() => {
    dirty.current = false;
  }, []);
  return { values, set, setValues, files, fileCtx, ready, restored, flush, discard, settle, staleBase, base: () => base.current };
}

/** Engine errors of the current values (the screen shows them all after a send attempt). */
export function formErrors(schema: FormSchema, values: FormValues, today: string, masters: Record<string, MasterOption[]>, data?: Record<string, unknown>, previous: FormValues = {}) {
  // Phase 11: years of new or changed date answers too (forms/yearRange)
  return evaluate(schema, values, { today, masters, data, years: { previous } }).errors;
}
