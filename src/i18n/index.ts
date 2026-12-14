/* eslint-disable import/no-named-as-default-member */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import hi from './locales/hi.json';
import mr from './locales/mr.json';

export const SUPPORTED_LANGUAGES = ['en', 'hi', 'mr'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const resources = { en: { translation: en }, hi: { translation: hi }, mr: { translation: mr } } as const;

/** BCP-47 locale used for dates/numbers. */
export const LOCALE_TAG: Record<Language, string> = { en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN' };

export function isSupported(lang: string | null | undefined): lang is Language {
  return !!lang && (SUPPORTED_LANGUAGES as readonly string[]).includes(lang);
}

/** Stored choice → device language → English. */
export function pickInitialLanguage(stored: string | null, deviceLanguageCodes: (string | null | undefined)[]): Language {
  if (isSupported(stored)) return stored;
  for (const code of deviceLanguageCodes) if (isSupported(code)) return code;
  return 'en';
}

/** Tenant terminology overrides: { customer: { en: 'Outlet', hi: 'आउटलेट' } }. */
type TermMap = Record<string, Partial<Record<Language, string>>>;
let tenantTerms: TermMap = {};
const TERM_KEYS = ['customer', 'customers', 'beat'] as const;

function applyTerminology(lang: string) {
  const vars: Record<string, string> = {};
  for (const key of TERM_KEYS) {
    vars[key] = tenantTerms[key]?.[lang as Language] ?? tenantTerms[key]?.en ?? i18n.t(`term.${key}`, { lng: lang });
  }
  // i18next reads defaultVariables on every t() call, so terms appear in every string ({{customer}}, {{beat}}).
  i18n.options.interpolation = { ...i18n.options.interpolation, defaultVariables: vars };
}

export function setTenantTerminology(terms: TermMap) {
  tenantTerms = terms;
  applyTerminology(i18n.language);
  i18n.emit('languageChanged', i18n.language); // re-render subscribers
}

export function initI18n(lang: Language) {
  if (!i18n.isInitialized) {
    i18n.use(initReactI18next).init({
      resources,
      lng: lang,
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
      returnNull: false,
      initAsync: false,
      react: { useSuspense: false },
    });
    i18n.on('languageChanged', (l) => applyTerminology(l));
  } else {
    i18n.changeLanguage(lang);
  }
  applyTerminology(lang);
  return i18n;
}

export function formatTime(iso: string | null | undefined, lang: string): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString(LOCALE_TAG[(isSupported(lang) ? lang : 'en') as Language], { hour: '2-digit', minute: '2-digit' });
}

export default i18n;

// Initialise synchronously at import so no component ever renders before translations exist.
initI18n('en');
