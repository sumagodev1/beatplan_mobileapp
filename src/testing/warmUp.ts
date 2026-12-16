/**
 * Jest only. react-native exports its components through lazy getters, so the first render in a test file
 * requires (and, with a cold transform cache, Babel-transforms) FlatList, Modal, ScrollView, … inside the first
 * test's 5 s budget. Under parallel workers that first test timed out (UI review MM6) while every later test took
 * ~60 ms. Touching the getters in `beforeAll` moves that one-off module loading out of the test.
 */
export function warmUpReactNative(): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native') as Record<string, unknown>;
  for (const name of [
    'AccessibilityInfo', 'ActivityIndicator', 'Animated', 'AppState', 'Easing', 'FlatList', 'Image', 'KeyboardAvoidingView', 'Linking', 'Modal',
    'Platform', 'Pressable', 'RefreshControl', 'ScrollView', 'StyleSheet', 'Switch', 'Text', 'TextInput', 'View', 'VirtualizedList',
  ]) void RN[name];
}
