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
const sampleListeners = new Set<SampleListener>();
const errorListeners = new Set<ErrorListener>();

export async function deliverSamples(samples: BackgroundSample[]): Promise<void> {
  if (!samples.length) return;
  if (!sampleListeners.size) {
    pending = [...pending, ...samples].slice(-PENDING_MAX);
    return;
  }
  for (const cb of [...sampleListeners]) await cb(samples);
}

export function deliverError(code: string): void {
  for (const cb of [...errorListeners]) cb(code);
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
  sampleListeners.clear();
  errorListeners.clear();
}
