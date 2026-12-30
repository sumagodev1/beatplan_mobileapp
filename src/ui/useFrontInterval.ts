import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { inFront } from '../core/appFront';

/**
 * Phase 11 (CPU use with the screen off): `setInterval` for a screen that works only while the app is in front. Behind
 * the screen it stops at its next turn; back in front `run` is called at once and the interval goes on.
 * `alsoWhile`: goes on in the background as long as this is true (an answer that could not be saved yet).
 */
export function useFrontInterval(run: () => unknown, ms: number, enabled = true, alsoWhile?: () => boolean): void {
  const latest = useRef({ run, alsoWhile });
  useEffect(() => {
    latest.current = { run, alsoWhile };
  });
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      timer ??= setInterval(() => {
        if (inFront() || latest.current.alsoWhile?.()) void latest.current.run();
        else stop();
      }, ms);
    };
    start();
    let away = !inFront(); // may be switched on behind the screen
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background') away = true;
      else if (st === 'active' && away) {
        away = false;
        void latest.current.run();
        start();
      }
    });
    return () => {
      stop();
      sub?.remove?.();
    };
  }, [enabled, ms]);
}
