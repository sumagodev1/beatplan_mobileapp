/**
 * PHASE10 §2.2 — hand-over point between the OS background task (`core/tracking/task.ts`, which may run headless,
 * before any screen) and whoever stores the samples (the GPS buffer). Samples that arrive before a listener exists are
 * kept in memory (bounded) and handed over as soon as one registers. Pure — no native imports.
 */
import type { BackgroundSample } from './types';

type SampleListener = (s: BackgroundSample[]) => void | Promise<void>;
type ErrorListener = (code: string) => void;

const PENDING_MAX = 2000;
let pending: BackgroundSample[] = [];
/** Samples that did not fit in memory (review H5: counted, never lost silently). */
let overflowed = 0;
const sampleListeners = new Set<SampleListener>();
const errorListeners = new Set<ErrorListener>();
/**
 * Review H5: where samples go while no listener exists (headless start, before the app subscribed) — the GPS buffer
 * in SQLite (`core/tracking/sink.ts`, set by the task module at load). Memory is only the fallback when it fails.
 */
let defaultSink: SampleListener | null = null;
let defaultErrorSink: ErrorListener | null = null;

export function setDefaultSampleSink(sink: SampleListener | null, errorSink: ErrorListener | null = null) {
  defaultSink = sink;
  defaultErrorSink = errorSink;
}

function keepInMemory(samples: BackgroundSample[]) {
  const all = [...pending, ...samples];
  overflowed += Math.max(0, all.length - PENDING_MAX);
  pending = all.slice(-PENDING_MAX);
}

export async function deliverSamples(samples: BackgroundSample[]): Promise<void> {
  if (!samples.length) return;
  if (!sampleListeners.size) {
    if (defaultSink) {
      try {
        await defaultSink(samples);
        return;
      } catch {
        // DB locked / not openable here: keep them for the app
      }
    }
    keepInMemory(samples);
    return;
  }
  for (const cb of [...sampleListeners]) await cb(samples);
}

export function deliverError(code: string): void {
  if (!errorListeners.size) {
    defaultErrorSink?.(code);
    return;
  }
  for (const cb of [...errorListeners]) cb(code);
}

/** Samples lost from the in-memory hand-over since the last call (the app adds them to the dropped count). */
export function takeOverflowed(): number {
  const n = overflowed;
  overflowed = 0;
  return n;
}

export function onBackgroundSamples(cb: SampleListener): () => void {
  sampleListeners.add(cb);
  if (pending.length) {
    const take = pending;
    pending = [];
    void cb(take);
  }
  return () => void sampleListeners.delete(cb);
}

export function onBackgroundError(cb: ErrorListener): () => void {
  errorListeners.add(cb);
  return () => void errorListeners.delete(cb);
}

/** Tests only. */
export function resetBackgroundHub() {
  pending = [];
  overflowed = 0;
  defaultSink = null;
  defaultErrorSink = null;
  sampleListeners.clear();
  errorListeners.clear();
}
