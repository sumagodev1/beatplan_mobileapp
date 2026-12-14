import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, type Language } from '../i18n';
import { KEYS, kv } from '../core/storage';
import { useApp } from '../core/app';
import { Body, Card, Screen, Title } from '../ui/components';
import { Text } from 'react-native';
import { useTheme } from '../ui/theme';

export async function changeLanguage(lang: Language, i18n: { changeLanguage: (l: string) => Promise<unknown> }) {
  await kv.setItem(KEYS.language, lang);
  await i18n.changeLanguage(lang);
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
          onPress={async () => {
            await changeLanguage(lang, i18n);
            router.replace(session === 'signedIn' ? '/(app)/(tabs)' : '/(auth)/org-code');
          }}
        >
          <Text style={{ fontSize: 20, fontWeight: '700', color: i18n.language === lang ? theme.primary : theme.text }}>
            {t(`language.${lang}`)} {i18n.language === lang ? '✓' : ''}
          </Text>
        </Card>
      ))}
    </Screen>
  );
}
