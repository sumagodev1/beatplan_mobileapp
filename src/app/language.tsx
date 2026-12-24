import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, type Language } from '../i18n';
import { KEYS, kv } from '../core/storage';
import { actions, useApp } from '../core/app';
import { Body, Card, Screen, Title } from '../ui/components';
import { Text, View } from 'react-native';
import { Icon } from '../ui/icons';
import { useTheme } from '../ui/theme';

export async function changeLanguage(lang: Language, i18n: { changeLanguage: (l: string) => Promise<unknown> }) {
  await kv.setItem(KEYS.language, lang);
  await i18n.changeLanguage(lang);
  // §11.14: notifications follow the person's language (sent now, or on the next heartbeat when offline).
  void actions.syncLanguage();
  // Texts the system keeps: Android notification channel names and the tracking notification.
  void actions.refreshSystemTexts();
}

export default function LanguageScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const session = useApp((s) => s.session);
  return (
    <Screen testID="language-screen">
      <Title>{t('language.title')}</Title>
      <Body muted>{t('language.subtitle')}</Body>
      {SUPPORTED_LANGUAGES.map((lang) => (
        <Card
          key={lang}
          testID={`lang-${lang}`}
          accessibilityLabel={t(`language.${lang}`)}
          selected={i18n.language === lang}
          onPress={async () => {
            await changeLanguage(lang, i18n);
            router.replace(session === 'signedIn' ? '/(app)/(tabs)' : '/(auth)/org-code');
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 20, fontWeight: '700', color: i18n.language === lang ? theme.primaryText : theme.text }}>{t(`language.${lang}`)}</Text>
            {i18n.language === lang ? <Icon name="check" size={24} color={theme.primaryText} /> : null}
          </View>
        </Card>
      ))}
    </Screen>
  );
}
