import type { ReactNode } from 'react';
import { View } from 'react-native';
import { spacing } from './theme';

/**
 * The lines of a card that cannot be tapped, read by a screen reader as one sentence. Only around content without a
 * button: a control inside could not be reached any more. `label` null = the lines are read one by one.
 */
export function Spoken({ label, testID, children }: { label: string | null; testID?: string; children: ReactNode }) {
  if (label === null) return <>{children}</>;
  return (
    <View testID={testID} accessible accessibilityLabel={label} style={{ gap: spacing.sm }}>
      {children}
    </View>
  );
}
