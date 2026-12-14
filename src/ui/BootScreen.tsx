import { ActivityIndicator, Image, StyleSheet, useColorScheme, View } from 'react-native';
import { useTranslation } from 'react-i18next';

/**
 * Shown while the app boots (i18n, encrypted DB, session, version policy).
 * Visually identical to the native splash (same mark, size and background) so the hand-off is seamless,
 * plus a small progress indicator. Uses fixed colours because tenant branding is not loaded yet.
 */
export const SPLASH_BG = '#0F5C57';
export const SPLASH_BG_DARK = '#0E1116';
export const SPLASH_IMAGE_WIDTH = 160;

export function BootScreen() {
  const dark = useColorScheme() === 'dark';
  const { t } = useTranslation();
  return (
    <View testID="boot-screen" style={[styles.root, { backgroundColor: dark ? SPLASH_BG_DARK : SPLASH_BG }]}>
      <Image
        source={require('../../assets/splash-icon.png')}
        style={{ width: SPLASH_IMAGE_WIDTH, height: SPLASH_IMAGE_WIDTH }}
        resizeMode="contain"
        accessibilityIgnoresInvertColors
      />
      <ActivityIndicator style={styles.spinner} color="#FFFFFF" accessibilityLabel={t('common.loading')} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  spinner: { position: 'absolute', bottom: 96 },
});
