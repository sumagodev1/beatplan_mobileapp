import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, type DimensionValue } from 'react-native';
import { useTranslation } from 'react-i18next';
import { radius, spacing, useTheme } from './theme';

/** Shared pulse so every placeholder on screen breathes in sync. Static when Reduce Motion is on. */
function usePulse() {
  const [v] = useState(() => new Animated.Value(0.55));
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((r) => alive && setReduce(r));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  useEffect(() => {
    if (reduce) {
      v.setValue(0.7);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(v, { toValue: 0.55, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduce, v]);
  return v;
}

export function SkeletonBlock({ width = '100%', height = 14, r = radius.sm, opacity }: { width?: DimensionValue; height?: number; r?: number; opacity: Animated.Value }) {
  const t = useTheme();
  return <Animated.View style={{ width, height, borderRadius: r, backgroundColor: t.neutralBg, opacity }} />;
}

/** Card-shaped placeholder matching list rows (title, subtitle, status pill). */
export function SkeletonList({ count = 4, testID }: { count?: number; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const pulse = usePulse();
  return (
    <View testID={testID ?? 'skeleton'} accessible accessibilityRole="progressbar" accessibilityLabel={tr('common.loading')} style={{ gap: spacing.md }}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={[styles.card, { backgroundColor: t.surface, borderColor: t.border }]}>
          <View style={styles.row}>
            <SkeletonBlock width="55%" height={16} opacity={pulse} />
            <SkeletonBlock width={72} height={22} r={radius.pill} opacity={pulse} />
          </View>
          <SkeletonBlock width="80%" opacity={pulse} />
          <SkeletonBlock width="40%" opacity={pulse} />
        </View>
      ))}
    </View>
  );
}

/** Dashboard placeholder: a summary card plus list rows. */
export function SkeletonDashboard() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const pulse = usePulse();
  return (
    <View testID="skeleton-dashboard" accessible accessibilityRole="progressbar" accessibilityLabel={tr('common.loading')} style={{ gap: spacing.md }}>
      {[0, 1].map((i) => (
        <View key={i} style={[styles.card, { backgroundColor: t.surface, borderColor: t.border }]}>
          <SkeletonBlock width="35%" height={16} opacity={pulse} />
          <SkeletonBlock width="60%" opacity={pulse} />
          <SkeletonBlock width="100%" height={48} r={radius.md} opacity={pulse} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
