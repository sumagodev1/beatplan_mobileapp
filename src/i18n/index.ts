/* eslint-disable import/no-named-as-default-member */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import hi from './locales/hi.json';
import mr from './locales/mr.json';
import * as fmt from '../core/orgFormat';
import { latinDigits, moneyTag } from '../core/digits';

export const SUPPORTED_LANGUAGES = ['en', 'hi', 'mr'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const resources = { en: { translation: en }, hi: { translation: hi }, mr: { translation: mr } } as const;

/** BCP-47 locale used for dates/numbers. */
/**
 * PHASE10 N.2 (GAPS "Hindi / Marathi number and time formatting"): one digit system everywhere — Latin digits in all
 * three languages (`-u-nu-latn`), so a Marathi date, a count in a sentence, an amount and a typed phone number never mix
 * Devanagari and Latin digits. Month / weekday names and AM / PM stay in the language (orgFormat DAY_PERIODS).
 */
export const LOCALE_TAG: Record<Language, string> = { en: 'en-IN', hi: 'hi-IN-u-nu-latn', mr: 'mr-IN-u-nu-latn' };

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
/** `tax_id` (review L12): the tax-ID label is terminology, neutral "Tax ID" unless the organization renames it (e.g. GSTIN). `pin_code` (P7 review L3): the postal-code label, neutral "Postal code" in English. */
// P10-I18N6: attendance, manager, employee, approval (keys of the server's term catalogue).
// PHASE10 §1.4: task(s), claim(s), leave, team, record added (tenant terminology; defaults in term.*).
export const TERM_KEYS = ['customer', 'customers', 'beat', 'visit', 'visits', 'position', 'territory', 'tax_id', 'pin_code', 'task', 'tasks', 'claim', 'claims', 'leave', 'team', 'record', 'attendance', 'manager', 'employee', 'approval'] as const;

/** Marathi people terms are plural out of respect ("व्यवस्थापकांना"); a renamed one takes "यां": "Area head यांना". */
const MR_PEOPLE: readonly string[] = ['manager', 'employee'];

/**
 * Sim run 2 L7, P10-I18N9: `{{<key>_obl}}` = the term as it stands before a postposition ("रजेसाठी", "दावे के").
 * Marathi writes the postposition on the word, so the string has no space: "{{leave_obl}}साठी". Hindi keeps its space.
 * The oblique form is known for the default term (`term_obl.<key>`), also as the last word of a longer one ("खर्च दावा" →
 * "खर्च दाव्या"). Any other name of the organization stays as written: in Marathi joined to a Devanagari word ("आउटलेटचे"),
 * after a space for a Latin one ("Time off साठी").
 */
const DEVANAGARI_END = /[\u0900-\u097F]$/;
function obliqueTerm(key: string, term: string, lang: string): string {
  const base = i18n.t(`term.${key}`, { lng: lang });
  if (term === base || term.endsWith(` ${base}`)) return term.slice(0, term.length - base.length) + i18n.t(`term_obl.${key}`, { lng: lang });
  if (lang !== 'mr') return term;
  if (MR_PEOPLE.includes(key)) return `${term} यां`;
  // Simulator part 2: a Devanagari name takes the postposition on the word ("आउटलेटचे"); a Latin one keeps a space.
  return DEVANAGARI_END.test(term) ? term : `${term} `;
}

function applyTerminology(lang: string) {
  const vars: Record<string, string> = {};
  for (const key of TERM_KEYS) {
    // `||` so an empty tenant label never wins over the next fallback.
    vars[key] = tenantTerms[key]?.[lang as Language] || tenantTerms[key]?.en || i18n.t(`term.${key}`, { lng: lang });
  }
  for (const key of TERM_KEYS) vars[`${key}_obl`] = obliqueTerm(key, vars[key]!, lang);
  // i18next reads defaultVariables on every t() call, so terms appear in every string ({{customer}}, {{beat}}, {{visit}}).
  i18n.options.interpolation = { ...i18n.options.interpolation, defaultVariables: vars };
}

/** A tenant term in a language (e.g. `role_field_employee`), or null when the organization has none. */
export function termLabel(key: string, lang: string): string | null {
  const t = tenantTerms[key];
  return t?.[lang as Language] || t?.en || null;
}

/**
 * PHASE10 §11.1: a role's display name — the organization's terminology `role_<template key>` in the user's language
 * (hi / mr defaults from the server), else the name the server sent.
 */
export function roleLabel(role: { key: string; name: string; templateKey?: string | null }, lang: string): string {
  const base = (role.templateKey || role.key || '').toLowerCase();
  return (base && termLabel(`role_${base}`, lang)) || role.name;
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

export default i18n;

// Initialise synchronously at import so no component ever renders before translations exist.
initI18n('en');

// ── One formatter for dates, times and distances (PHASE7 UI review M12 / L12): the organization's date format,
// 12 / 24-hour clock and km / mi from bootstrap.orgSettings (core/app.ts calls setOrgFormat when it changes).
let orgFormat: fmt.OrgFormat = fmt.DEFAULT_ORG_FORMAT;
const tagOf = (lang: string) => LOCALE_TAG[(isSupported(lang) ? lang : 'en') as Language];

/** Set from `bootstrap.orgSettings` (null / missing → defaults) and the organization's time zone (Phase 11); re-renders every useTranslation() subscriber. */
export function setOrgFormat(settings: Parameters<typeof fmt.orgFormatOf>[0], timeZone: string | null = null) {
  const next = fmt.orgFormatOf(settings, timeZone);
  if (next.dateFormat === orgFormat.dateFormat && next.hour12 === orgFormat.hour12 && next.distanceUnit === orgFormat.distanceUnit && next.weekStart === orgFormat.weekStart && next.timeZone === orgFormat.timeZone) return;
  orgFormat = next;
  if (i18n.isInitialized) i18n.emit('languageChanged', i18n.language);
}
export function getOrgFormat(): fmt.OrgFormat {
  return orgFormat;
}

/**
 * A text that sends the person to the web has a second wording (`<key>_phoneOnly`, an i18next context) for people who
 * may sign in on the phone only: they are never sent to a place they can't reach. Set with the bootstrap (core/app.ts).
 */
let webSignIn = true;
export function setWebSignIn(allowed: boolean) {
  if (allowed === webSignIn) return;
  webSignIn = allowed;
  if (i18n.isInitialized) i18n.emit('languageChanged', i18n.language);
}
/** `t(key, { ...webContext() })`; a key without a second wording keeps its text. */
export const webContext = (): { context?: 'phoneOnly' } => (webSignIn ? {} : { context: 'phoneOnly' });

/** A count in the language's number format ("1,234" / "१,२३४" where the locale uses its digits). */
export function formatCount(n: number, lang: string): string {
  try {
    return latinDigits(new Intl.NumberFormat(tagOf(lang), { maximumFractionDigits: 0 }).format(n));
  } catch {
    return String(Math.round(n));
  }
}
/** A quantity that may be fractional (leave days 0.5, km 12.4): up to `maxFractionDigits`, no trailing zeros. */
export function formatDecimal(n: number, lang: string, maxFractionDigits = 2): string {
  try {
    return latinDigits(new Intl.NumberFormat(tagOf(lang), { maximumFractionDigits: maxFractionDigits }).format(n));
  } catch {
    return String(Math.round(n * 10 ** maxFractionDigits) / 10 ** maxFractionDigits);
  }
}
/** A month `YYYY-MM` as "December 2026" in the user's language. */
export function formatMonth(month: string, lang: string): string {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m) return month;
  try {
    return latinDigits(new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(tagOf(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' }));
  } catch {
    return month;
  }
}
/** Money in its currency, in the language's number format ("₹5,400.00"); an unknown currency code → "XYZ 5,400". */
export function formatMoney(value: number, currency: string | null | undefined, lang: string): string {
  try {
    if (currency) return latinDigits(new Intl.NumberFormat(moneyTag(tagOf(lang)), { style: 'currency', currency, maximumFractionDigits: 2 }).format(value));
  } catch {
    // unknown ISO code: code + number
  }
  return [currency, latinDigits(new Intl.NumberFormat(tagOf(lang), { maximumFractionDigits: 2 }).format(value))].filter(Boolean).join(' ');
}
/** The organization's date pattern: "16/12/2026". */
export function formatDate(date: Date | string | number | null | undefined, lang: string): string {
  return fmt.formatDate(date, tagOf(lang), orgFormat);
}
/** "Mon, 14 Dec" (order from the organization's date format) in the user's language (hero cards, list days). */
/**
 * Sim run 2 L6: a number stays on one line with the word next to it ("23 Dec", "10:30 AM", "5 min"): at the largest
 * text sizes a date / time wrapped between them (or mid-number). Spaces after punctuation ("Wed, ") may still wrap.
 */
export function keepTogether(text: string): string {
  return text.replace(/(\p{Nd})[ \u202F](?=\S)/gu, '$1\u00A0').replace(/([\p{L}\p{M}])[ \u202F](?=\p{Nd})/gu, '$1\u00A0');
}

export function formatDay(date: Date | string | number, lang: string): string {
  return fmt.formatDay(date, tagOf(lang), orgFormat);
}
/** "Mon, 14 Dec 2026" (form date fields). */
export function formatDayWithYear(date: Date | string | number, lang: string): string {
  return fmt.formatDay(date, tagOf(lang), orgFormat, true);
}
/** Clock time of an instant, 12 / 24 h per the organization. */
export function formatTime(iso: string | number | Date | null | undefined, lang: string): string {
  return fmt.formatTime(iso, tagOf(lang), orgFormat);
}
/** Date + time of an instant. */
export function formatDateTime(iso: string | number | null | undefined, lang: string): string {
  return fmt.formatDateTime(iso, tagOf(lang), orgFormat);
}
/** Wall-clock 'HH:MM' (shift times, form time values), 12 / 24 h per the organization. */
export function formatClock(hhmm: string | null | undefined, lang: string): string {
  return fmt.formatClock(hhmm, tagOf(lang), orgFormat);
}
/** "120 m" / "1.2 km" or "300 ft" / "1.4 mi" (organization unit unless given), unit words translated (units.*). */
export function formatDistance(m: number | null | undefined, lang: string, unit?: 'KM' | 'MI'): string {
  if (m === null || m === undefined || !Number.isFinite(m)) return '';
  const d = fmt.distanceParts(m, { distanceUnit: unit ?? orgFormat.distanceUnit });
  let value: string;
  try {
    value = d.value.toLocaleString(tagOf(lang), { minimumFractionDigits: d.decimals, maximumFractionDigits: d.decimals });
  } catch {
    value = d.value.toFixed(d.decimals);
  }
  return i18n.t(`units.${d.unit}`, { lng: lang, value });
}
