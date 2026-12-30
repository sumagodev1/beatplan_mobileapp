import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { actions } from '../../core/app';
import type { NewFileRef } from '../../core/fieldwork/files';
import { useFrontInterval } from '../useFrontInterval';
import { AUTOSAVE_MS } from './formSession';

type Snapshot = { values: Record<string, unknown>; files: readonly NewFileRef[] };

/**
 * Review M5: autosave of a hand-built screen (expense claim, visit completion, leave request) into the same
 * encrypted draft store the form renderer uses, so an app kill while the camera is open loses nothing.
 * Saves only after `touch()` (a real edit) and keeps the state dirty until a save works (as M17).
 */
export function useDraftAutosave(key: string, snapshot: Snapshot | null, enabled = true, opts: { auto?: boolean } = {}) {
  const latest = useRef<Snapshot | null>(snapshot);
  const dirty = useRef(false);
  const edits = useRef(0);
  // `auto`: any change of the snapshot from the one the screen started with (or last cleared) counts as an edit.
  const baseline = useRef<string | null>(null);
  const json = opts.auto && enabled ? JSON.stringify(snapshot) : null;
  useEffect(() => {
    latest.current = snapshot;
  }, [snapshot]);
  useEffect(() => {
    if (json === null) return;
    if (baseline.current === null) baseline.current = json;
    else if (json !== baseline.current) {
      dirty.current = true;
      edits.current++;
    }
  }, [json]);

  const flush = useCallback(async () => {
    const cur = latest.current;
    if (!dirty.current || !cur) return;
    const at = edits.current;
    try {
      await actions.saveDraft(key, cur.values, cur.files);
      if (edits.current === at) dirty.current = false;
    } catch {
      // stays dirty: tried again on the next tick
    }
  }, [key]);

  useEffect(() => {
    if (!enabled) return;
    // Android report 1 (seen once): leaving the app saves at once, not up to AUTOSAVE_MS later (a swipe-away kills it).
    const away = AppState.addEventListener('change', (st) => {
      if (st !== 'active') void flush();
    });
    return () => {
      away.remove();
      void flush();
    };
  }, [enabled, flush]);

  // behind the screen only while the save at leaving has not worked
  useFrontInterval(flush, AUTOSAVE_MS, enabled, () => dirty.current);

  const touch = useCallback(() => {
    dirty.current = true;
    edits.current++;
  }, []);
  /** The work was queued (or thrown away): stop saving and remove the draft. */
  const clear = useCallback(async () => {
    dirty.current = false;
    edits.current++;
    baseline.current = latest.current ? JSON.stringify(latest.current) : null;
    await actions.discardDraft(key).catch(() => undefined);
  }, [key]);
  return { touch, clear, flush };
}
