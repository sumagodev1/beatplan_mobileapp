import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { getLocation, type Coords } from '../core/location';
import { Button } from './components';
import { font, radius, spacing, useTheme } from './theme';

/** After this wait the user may go on without a position (only when the step does not need one). */
export const LOCATE_SKIP_AFTER_MS = 4000;

export type LocatingState = { required: boolean; canSkip: boolean };

/**
 * Position for a visit step (Phase 8 simulator run): the fix can take several seconds, so the screen shows "Getting
 * location…" while it waits. When the workflow does not require GPS evidence for the step (tenant data, `needsGps`),
 * "Continue without location" appears after a short wait and the step goes on with no position. When GPS is required
 * the wait runs to the location timeout and the server-side evidence rule decides (EVIDENCE_REQUIRED is shown).
 */
export function useLocate(read: (ask: boolean) => Promise<Coords | null> = getLocation) {
  const [locating, setLocating] = useState<LocatingState | null>(null);
  const skipRef = useRef<(() => void) | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      skipRef.current?.();
    };
  }, []);
  const locate = useCallback(
    // `ask` (simulator H8): a step with a radius rule asks for the permission when it was never asked.
    async (required: boolean, ask = false): Promise<Coords | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      setLocating({ required, canSkip: false });
      try {
        return await new Promise<Coords | null>((resolve) => {
          skipRef.current = () => resolve(null);
          if (!required) timer = setTimeout(() => alive.current && setLocating((s) => (s ? { ...s, canSkip: true } : s)), LOCATE_SKIP_AFTER_MS);
          read(ask).then(resolve, () => resolve(null));
        });
      } finally {
        if (timer) clearTimeout(timer);
        skipRef.current = null;
        if (alive.current) setLocating(null);
      }
    },
    [read],
  );
  const skip = useCallback(() => skipRef.current?.(), []);
  return { locating, locate, skip };
}

export function LocatingNotice({ state, onSkip, testID = 'visit-locating' }: { state: LocatingState | null; onSkip: () => void; testID?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (!state) return null;
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={{ gap: spacing.sm, backgroundColor: theme.infoBg, borderRadius: radius.md, padding: spacing.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <ActivityIndicator color={theme.info} />
        <Text style={{ flex: 1, color: theme.info, fontSize: font.sm, fontWeight: '700' }}>{t('visit.locating')}</Text>
      </View>
      {state.required ? <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('visit.locationNeeded')}</Text> : null}
      {!state.required && state.canSkip ? <Button testID={`${testID}-skip`} variant="secondary" title={t('visit.continueWithoutLocation')} onPress={onSkip} /> : null}
    </View>
  );
}
