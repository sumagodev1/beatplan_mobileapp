import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { HEADING_MAX_FONT_SCALE } from './components';
import { Icon } from './icons';
import { font, spacing, TOUCH_MIN, useTheme } from './theme';

/** A round arrow button (previous / next); its words are for the screen reader. */
export function NavButton({ testID, icon, label, onPress }: { testID: string; icon: 'back' | 'chevronRight'; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, borderRadius: TOUCH_MIN / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: t.surface, borderWidth: 1, borderColor: t.border }}
    >
      <Icon name={icon} size={20} color={t.text} />
    </Pressable>
  );
}

/**
 * The month or day shown, between an arrow back and an arrow on. Look on the simulator (2026-12-30): with two buttons
 * in words the title had no room left and "December 2026" stood one letter per line; here the title has the room.
 */
export function PeriodNav({ testID, titleTestID, title, prev, next, onPrev, onNext }: {
  testID: string; titleTestID: string; title: ReactNode; prev: string; next: string; onPrev: () => void; onNext: () => void;
}) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <NavButton testID={`${testID}-prev`} icon="back" label={prev} onPress={onPrev} />
      <Text testID={titleTestID} accessibilityRole="header" accessibilityLiveRegion="polite" maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ flex: 1, textAlign: 'center', color: t.text, fontSize: font.lg, fontWeight: '800' }}>
        {title}
      </Text>
      <NavButton testID={`${testID}-next`} icon="chevronRight" label={next} onPress={onNext} />
    </View>
  );
}
