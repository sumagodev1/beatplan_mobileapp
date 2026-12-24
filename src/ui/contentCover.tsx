import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp } from '../core/app';
import { coverContent } from './gateRoute';
import { useTheme } from './theme';

/** F5: an opaque cover over everything (the app's name only) while the content must not be seen. */
export function ContentCover() {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View testID="content-cover" accessibilityElementsHidden={false} accessibilityLabel={t('common.appName')} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000, elevation: 1000, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.bg }}>
      <Text style={{ fontSize: 30, fontWeight: '800', color: theme.primaryText }}>{t('common.appName')}</Text>
    </View>
  );
}

/**
 * Review of da06dd6 (2): a native Modal (sheets, the form's choice list, the side menu, the permission sheet) is its
 * own window above the root cover. Each draws the same cover inside itself, as the LAST child, from the same rule.
 * Modals only open inside the app, so the rule is read for the app's group.
 */
export function CoverInModal() {
  const covered = useApp((s) =>
    coverContent({ gate: s.gate, session: s.session, locked: s.locked, notice: s.authNotice, storageUnavailable: s.storageUnavailable, covered: s.covered, orgKnown: !!s.orgCode }, '(app)'),
  );
  return covered ? <ContentCover /> : null;
}
