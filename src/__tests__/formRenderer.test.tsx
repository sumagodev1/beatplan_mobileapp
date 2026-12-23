/**
 * PHASE6_CONTRACT §8/§9: React Native form renderer — every Phase 6 field type, en / hi / mr with tenant terminology,
 * engine-driven visibility / required / read-only / calculated values, error codes through i18n, dependent master
 * lists, the "update the app / use the web" placeholder, and large-text safety (no clipped / fixed-height text).
 */
import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { FormRenderer, formatNumber, parseNumberInput, unsupportedFields } from '../ui/forms/FormRenderer';
import { formatDateValue, formatTimeValue, localDigits, monthWeeks, parseDateValue } from '../ui/forms/pickers';
import { errorText, localize } from '../ui/forms/formText';
import type { FormSchema, FormValues, MasterOption } from '../core/forms/types';
import { useApp } from '../core/app';
import { DEFAULT_ORG_TIME_ZONE, orgDayOf, orgTimeZone } from '../core/orgTime';

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));



const L = (en: string, hi: string, mr: string) => ({ en, hi, mr });

const schema: FormSchema = {
  schemaVersion: 1,
  fields: [
    { key: 'sec', type: 'section', labels: L('{{customer}} details', '{{customer}} विवरण', '{{customer}} तपशील') },
    { key: 'name', type: 'text', labels: L('Name', 'नाम', 'नाव'), required: true, help: L('As on the board', 'बोर्ड के अनुसार', 'फलकानुसार') },
    { key: 'notes', type: 'longtext', labels: L('Notes', 'टिप्पणी', 'नोंद') },
    { key: 'qty', type: 'number', labels: L('Quantity', 'मात्रा', 'प्रमाण'), min: 1 },
    { key: 'rate', type: 'decimal', labels: L('Rate', 'दर', 'दर') },
    { key: 'price', type: 'currency', labels: L('Price', 'कीमत', 'किंमत'), ui: { currency: 'INR' } },
    { key: 'total', type: 'calculated', labels: L('Total', 'कुल', 'एकूण'), expression: { '*': [{ var: 'qty' }, { var: 'price' }] } },
    { key: 'on', type: 'date', labels: L('Date', 'तारीख', 'तारीख') },
    { key: 'at', type: 'time', labels: L('Time', 'समय', 'वेळ') },
    { key: 'kind', type: 'radio', labels: L('Kind', 'प्रकार', 'प्रकार'), options: [{ value: 'NEW', labels: L('New', 'नया', 'नवीन') }, { value: 'OLD', labels: L('Old', 'पुराना', 'जुने') }] },
    { key: 'serial', type: 'text', labels: L('Serial', 'सीरियल', 'सीरियल'), visibleIf: { '==': [{ var: 'kind' }, 'OLD'] }, required: true },
    { key: 'agree', type: 'checkbox', labels: L('Owner present', 'मालिक मौजूद', 'मालक हजर') },
    { key: 'tags', type: 'multiselect', labels: L('Tags', 'टैग', 'टॅग'), options: [{ value: 'a', labels: L('A', 'ए', 'ए') }, { value: 'b', labels: L('B', 'बी', 'बी') }] },
    { key: 'stars', type: 'rating', labels: L('Rating', 'रेटिंग', 'रेटिंग') },
    { key: 'category', type: 'dropdown', labels: L('Category', 'श्रेणी', 'श्रेणी'), options: 'master:customer_category' },
    { key: 'state', type: 'lookup', labels: L('State', 'राज्य', 'राज्य'), lookup: { master: 'state' } },
    { key: 'city', type: 'lookup', labels: L('City', 'शहर', 'शहर'), lookup: { master: 'city' }, ui: { parentField: 'state' } },
    { key: 'locked', type: 'text', labels: L('Locked', 'लॉक', 'लॉक'), readOnly: true },
    { key: 'pic', type: 'photo', labels: L('Shop photo', 'दुकान फोटो', 'दुकान फोटो') },
  ],
};

const masters: Record<string, MasterOption[]> = {
  customer_category: [{ value: 'A', labels: L('Category A', 'श्रेणी A', 'श्रेणी A') }, { value: 'B', labels: L('Category B', 'श्रेणी B', 'श्रेणी B') }],
  state: [{ value: 'MH', labels: L('Maharashtra', 'महाराष्ट्र', 'महाराष्ट्र') }, { value: 'KA', labels: L('Karnataka', 'कर्नाटक', 'कर्नाटक') }],
  city: [
    { value: 'PUNE', labels: L('Pune', 'पुणे', 'पुणे'), parent: 'MH' },
    { value: 'NSK', labels: L('Nashik', 'नासिक', 'नाशिक'), parent: 'MH' },
    { value: 'BLR', labels: L('Bengaluru', 'बेंगलुरु', 'बंगळुरू'), parent: 'KA' },
  ],
};

function Harness({ initial = {}, showErrors = false, readOnly = false, onValues }: { initial?: FormValues; showErrors?: boolean; readOnly?: boolean; onValues?: (v: FormValues) => void }) {
  const [values, setValues] = useState<FormValues>(initial);
  return (
    <FormRenderer
      schema={schema}
      values={values}
      masters={masters}
      showErrors={showErrors}
      readOnly={readOnly}
      today="2026-12-15"
      onChange={(k, v) =>
        setValues((s) => {
          const next = { ...s, [k]: v };
          onValues?.(next);
          return next;
        })
      }
    />
  );
}

// MM6: load react-native's lazily required components before the first test, not inside its time budget.
beforeAll(() => warmUpReactNative(), 30_000);

beforeEach(async () => {
  setTenantTerminology({ customer: { en: 'Outlet', hi: 'आउटलेट', mr: 'आउटलेट' } });
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

describe('FormRenderer — every Phase 6 type', () => {
  it('renders each supported type and the placeholder for others', () => {
    render(<Harness />);
    // section with tenant terminology
    expect(screen.getByText('Outlet details')).toBeTruthy();
    for (const k of ['name', 'notes', 'qty', 'rate', 'price', 'total', 'on', 'at', 'kind', 'agree', 'tags', 'stars', 'category', 'state', 'city', 'locked']) {
      expect(screen.getByTestId(`form-${k}`)).toBeTruthy();
    }
    expect(screen.queryByTestId('form-serial')).toBeNull(); // visibleIf false
    // PHASE10 §3.2: photo renders on the phone now (without a FormFiles context it says files are added elsewhere).
    expect(screen.getByTestId('form-pic')).toBeTruthy();
    expect(screen.getByText(i18n.t('forms.media.notHere'))).toBeTruthy();
    expect(unsupportedFields(schema)).toEqual([]);
    // Only a type unknown to this build is unsupported (forward compatibility).
    expect(unsupportedFields({ ...schema, fields: [...(schema.fields ?? []), { key: 'holo', type: 'hologram' } as never] }).map((f) => f.key)).toEqual(['holo']);
  });

  it('text, numbers, calculated, date/time, checkbox, rating, chips', () => {
    const seen: FormValues[] = [];
    render(<Harness onValues={(v) => seen.push(v)} />);
    fireEvent.changeText(screen.getByTestId('form-name'), 'Asha Stores');
    fireEvent.changeText(screen.getByTestId('form-qty'), '3');
    fireEvent.changeText(screen.getByTestId('form-price'), '12.5');
    expect(screen.getByTestId('form-total')).toHaveProp('accessibilityLabel', 'Total: 37.5');
    fireEvent.press(screen.getByTestId('form-on-now'));
    fireEvent.press(screen.getByTestId('form-at-type')); // typed fallback
    fireEvent.changeText(screen.getByTestId('form-at-input'), '09:30');
    fireEvent.press(screen.getByTestId('form-agree'));
    fireEvent.press(screen.getByTestId('form-stars-4'));
    fireEvent.press(screen.getByTestId('form-tags-a'));
    fireEvent.press(screen.getByTestId('form-tags-b'));
    fireEvent.press(screen.getByTestId('form-kind-OLD'));
    expect(screen.getByTestId('form-serial')).toBeTruthy(); // now visible
    const last = seen[seen.length - 1]!;
    expect(last).toMatchObject({ name: 'Asha Stores', qty: 3, price: 12.5, on: '2026-12-15', at: '09:30', agree: true, stars: 4, tags: ['a', 'b'], kind: 'OLD' });
    expect(screen.getByTestId('form-agree')).toHaveProp('accessibilityState', { checked: true });
  });

  it('master dropdown + dependent lookup (child cleared when the parent changes)', () => {
    const seen: FormValues[] = [];
    render(<Harness onValues={(v) => seen.push(v)} />);
    expect(screen.getByText('Choose the field above first.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('form-state'));
    fireEvent.press(screen.getByTestId('form-state-sheet-MH'));
    fireEvent.press(screen.getByTestId('form-city'));
    expect(screen.queryByTestId('form-city-sheet-BLR')).toBeNull();
    fireEvent.press(screen.getByTestId('form-city-sheet-PUNE'));
    expect(seen[seen.length - 1]).toMatchObject({ state: 'MH', city: 'PUNE' });
    fireEvent.press(screen.getByTestId('form-state'));
    fireEvent.press(screen.getByTestId('form-state-sheet-KA'));
    expect(seen[seen.length - 1]).toMatchObject({ state: 'KA', city: null });
    fireEvent.press(screen.getByTestId('form-category'));
    fireEvent.press(screen.getByTestId('form-category-sheet-B'));
    expect(seen[seen.length - 1]).toMatchObject({ category: 'B' });
  });

  it('shows engine errors via i18n codes (en)', () => {
    render(<Harness initial={{ qty: 0, kind: 'OLD', on: '15/12/2026' }} showErrors />);
    expect(screen.getAllByText('This field is required.').length).toBe(2); // name + serial
    expect(screen.getByText('Must be at least 1.')).toBeTruthy();
    expect(screen.getByText('Enter a date (YYYY-MM-DD).')).toBeTruthy();
  });

  it('typed text that is not a number is kept and reported (TYPE), not silently changed', () => {
    expect(parseNumberInput('12.')).toBe(12);
    expect(parseNumberInput('1a')).toBe('1a');
    expect(parseNumberInput('')).toBeNull();
    render(<Harness showErrors />);
    fireEvent.changeText(screen.getByTestId('form-qty'), '1a');
    expect(screen.getByText('Enter a number.')).toBeTruthy();
  });

  it('read-only form shows values (approval record summary)', () => {
    render(<Harness readOnly initial={{ name: 'Asha', qty: 2, price: 100, category: 'A', tags: ['a'], agree: false }} />);
    expect(screen.getByTestId('form-name')).toHaveProp('accessibilityLabel', 'Name: Asha');
    expect(screen.getByTestId('form-category')).toHaveProp('accessibilityLabel', 'Category: Category A');
    expect(screen.getByTestId('form-agree')).toHaveProp('accessibilityLabel', 'Owner present: No');
    expect(screen.getByTestId('form-price')).toHaveProp('accessibilityLabel', 'Price: INR 100.00');
    expect(screen.queryByTestId('form-on-now')).toBeNull();
  });
});

describe.each([
  ['hi', 'आउटलेट विवरण', 'यह फ़ील्ड आवश्यक है।', 'कम से कम 1 होना चाहिए।'],
  ['mr', 'आउटलेट तपशील', 'हे फील्ड आवश्यक आहे.', 'किमान 1 असावे.'],
])('FormRenderer in %s', (lang, section, required, min) => {
  it('labels, terminology and errors are translated', async () => {
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
    render(<Harness initial={{ qty: 0 }} showErrors />);
    expect(screen.getByText(section)).toBeTruthy();
    expect(screen.getAllByText(required).length).toBeGreaterThan(0);
    expect(screen.getByText(min)).toBeTruthy();
    expect(screen.getByText(i18n.t('forms.media.notHere'))).toBeTruthy();
  });
});

describe('date and time pickers (MM2)', () => {
  const last = (seen: FormValues[]) => seen[seen.length - 1]!;

  it('date: the calendar opens on the value month, a day picks and closes; months move; typed fallback kept', () => {
    const seen: FormValues[] = [];
    render(<Harness initial={{ on: '2026-11-03' }} onValues={(v) => seen.push(v)} />);
    expect(screen.getByTestId('form-on').props.accessibilityLabel).toMatch(/^Date: Tue, 3 Nov,? 2026$/);
    fireEvent.press(screen.getByTestId('form-on'));
    expect(screen.getByTestId('form-on-picker-month')).toHaveTextContent('November 2026');
    expect(screen.getByTestId('form-on-picker-day-2026-11-03')).toHaveProp('accessibilityState', { selected: true, disabled: false });
    fireEvent.press(screen.getByTestId('form-on-picker-next'));
    expect(screen.getByTestId('form-on-picker-month')).toHaveTextContent('December 2026');
    // today (from the app's clock) is announced as today
    expect(screen.getByTestId('form-on-picker-day-2026-12-15')).toHaveProp('accessibilityLabel', 'Tuesday, 15 December 2026, today');
    fireEvent.press(screen.getByTestId('form-on-picker-next'));
    expect(screen.getByTestId('form-on-picker-month')).toHaveTextContent('January 2027');
    fireEvent.press(screen.getByTestId('form-on-picker-prev'));
    fireEvent.press(screen.getByTestId('form-on-picker-day-2026-12-24'));
    expect(last(seen)).toMatchObject({ on: '2026-12-24' });
    expect(screen.queryByTestId('form-on-picker-month')).toBeNull();
    // fallback: type the value
    fireEvent.press(screen.getByTestId('form-on-type'));
    fireEvent.changeText(screen.getByTestId('form-on-input'), '2026-12-01');
    expect(last(seen)).toMatchObject({ on: '2026-12-01' });
  });

  it('date: Today and Clear in the picker; days outside min / max are disabled', () => {
    const seen: FormValues[] = [];
    const ranged: FormSchema = { schemaVersion: 1, fields: [{ key: 'd', type: 'date', labels: { en: 'Due' }, min: '2026-12-10', max: '2026-12-20' }] };
    function H() {
      const [v, setV] = useState<FormValues>({ d: '2026-12-12' });
      return <FormRenderer schema={ranged} values={v} today="2026-12-15" onChange={(k, x) => setV((s) => { const n = { ...s, [k]: x }; seen.push(n); return n; })} />;
    }
    render(<H />);
    fireEvent.press(screen.getByTestId('form-d'));
    expect(screen.getByTestId('form-d-picker-day-2026-12-09')).toHaveProp('accessibilityState', { selected: false, disabled: true });
    expect(screen.getByTestId('form-d-picker-day-2026-12-21')).toHaveProp('accessibilityState', { selected: false, disabled: true });
    fireEvent.press(screen.getByTestId('form-d-picker-today'));
    expect(last(seen)).toEqual({ d: '2026-12-15' });
    fireEvent.press(screen.getByTestId('form-d'));
    fireEvent.press(screen.getByTestId('form-d-picker-clear'));
    expect(last(seen)).toEqual({ d: null });
  });

  it('time: hour and minute radios report checked; Set writes HH:MM; Cancel changes nothing', () => {
    const seen: FormValues[] = [];
    render(<Harness initial={{ at: '09:30' }} onValues={(v) => seen.push(v)} />);
    fireEvent.press(screen.getByTestId('form-at'));
    expect(screen.getByTestId('form-at-picker-hour-9')).toHaveProp('accessibilityState', { checked: true });
    expect(screen.getByTestId('form-at-picker-minute-30')).toHaveProp('accessibilityState', { checked: true });
    fireEvent.press(screen.getByTestId('form-at-picker-cancel'));
    expect(seen).toEqual([]);
    fireEvent.press(screen.getByTestId('form-at'));
    fireEvent.press(screen.getByTestId('form-at-picker-hour-14'));
    fireEvent.press(screen.getByTestId('form-at-picker-minute-5'));
    expect(screen.getByTestId('form-at-picker-hour-9')).toHaveProp('accessibilityState', { checked: false });
    fireEvent.press(screen.getByTestId('form-at-picker-set'));
    expect(last(seen)).toMatchObject({ at: '14:05' });
  });

  it('a value that does not parse keeps the typed field open (to be fixed), with its error', () => {
    render(<Harness initial={{ on: '15/12/2026' }} showErrors />);
    expect(screen.getByTestId('form-on-input').props.value).toBe('15/12/2026');
    expect(screen.queryByTestId('form-on-type')).toBeNull();
  });

  it.each([
    ['hi', 'दिसंबर 2026', '15'],
    ['mr', 'डिसेंबर 2026', '15'],
  ])('%s: month / day names and digits follow the app locale', async (lang, month, day) => {
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
    render(<Harness initial={{ on: '2026-12-15' }} />);
    fireEvent.press(screen.getByTestId('form-on'));
    expect(screen.getByTestId('form-on-picker-month')).toHaveTextContent(month);
    if (lang === 'mr') expect(screen.getByTestId('form-on-picker-day-2026-12-15')).toHaveTextContent(day);
    expect(screen.getByTestId('form-on-picker-day-2026-12-15').props.accessibilityLabel).toMatch(/आज$/);
  });

  it('helpers: real dates only, Sunday-first weeks, locale digits', () => {
    expect(parseDateValue('2026-02-30')).toBeNull();
    expect(parseDateValue('2026-02-28')).toEqual({ y: 2026, m: 2, d: 28 });
    const weeks = monthWeeks(2026, 12); // 1 Dec 2026 is a Tuesday
    expect(weeks[0]).toEqual([null, null, 1, 2, 3, 4, 5]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
    // PHASE10 N.2: Latin digits in every language.
    expect(localDigits(7, 'mr', 2)).toBe('07');
    expect(formatTimeValue('09:05', 'mr')).toBe('09:05');
    expect(formatTimeValue('9:5', 'en')).toBe('9:5');
    expect(formatDateValue('2026-12-16', 'en')).toMatch(/^Wed, 16 Dec,? 2026$/);
  });

  it('open pickers are large-text safe (no clipping, no fixed heights)', () => {
    render(<Harness initial={{ on: '2026-12-15' }} />);
    fireEvent.press(screen.getByTestId('form-on'));
    const bad: string[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as { type: string; props: Record<string, unknown>; children: unknown[] | null };
      const style = ([] as unknown[]).concat(node.props?.style ?? []).flat(5).filter(Boolean) as Record<string, unknown>[];
      if (node.type === 'Text' && node.props.numberOfLines) bad.push('numberOfLines');
      if (node.props?.allowFontScaling === false) bad.push('allowFontScaling=false');
      for (const s of style) if (typeof s.height === 'number') bad.push(`height ${String(s.height)} on ${node.type}`);
      walk(node.children);
    };
    walk(screen.toJSON());
    expect(bad).toEqual([]);
  });
});

describe('radios report checked (MM4)', () => {
  it('chips, rating and list options', () => {
    render(<Harness initial={{ kind: 'NEW', stars: 3, category: 'A' }} />);
    expect(screen.getByTestId('form-kind-NEW')).toHaveProp('accessibilityState', { checked: true });
    expect(screen.getByTestId('form-kind-OLD')).toHaveProp('accessibilityState', { checked: false });
    expect(screen.getByTestId('form-stars-3').props.accessibilityState).toMatchObject({ checked: true });
    fireEvent.press(screen.getByTestId('form-category'));
    expect(screen.getByTestId('form-category-sheet-A')).toHaveProp('accessibilityState', { checked: true });
  });
});

describe('large text safety', () => {
  it('no text is clipped to a line count and no field has a fixed height', () => {
    const { toJSON } = render(<Harness initial={{ kind: 'OLD' }} showErrors />);
    const bad: string[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as { type: string; props: Record<string, unknown>; children: unknown[] | null };
      const style = ([] as unknown[]).concat(node.props?.style ?? []).flat(5).filter(Boolean) as Record<string, unknown>[];
      if (node.type === 'Text' && node.props.numberOfLines) bad.push(`numberOfLines on ${String(node.props.testID ?? 'text')}`);
      if (node.props?.allowFontScaling === false) bad.push('allowFontScaling=false');
      for (const s of style) if (typeof s.height === 'number' && node.type !== 'Image') bad.push(`height ${String(s.height)} on ${node.type}`);
      walk(node.children);
    };
    walk(toJSON());
    expect(bad).toEqual([]);
  });
});

describe('form text helpers', () => {
  it('localize falls back to English and fills terminology', () => {
    expect(localize({ en: 'Visit {{customer}}' }, 'mr')).toBe('Visit Outlet');
    expect(localize({ hi: 'केवल हिंदी' }, 'en')).toBe('केवल हिंदी');
    expect(localize({ en: 'x {{unknown}}' }, 'en')).toBe('x {{unknown}}');
  });
  it('errorText: unknown codes and tenant rule messages', () => {
    const t = i18n.t.bind(i18n);
    expect(errorText(t, { path: 'a', code: 'SOMETHING_NEW' as 'RULE' })).toBe('Check this value.');
    expect(errorText(t, { path: '', code: 'RULE', params: { rule: 'r', message: { en: 'Discount too high' } } })).toBe('Discount too high');
    expect(errorText(t, { path: 'a', code: 'MAX', params: { kind: 'count', limit: 3 } })).toBe('Choose at most 3.');
    expect(errorText(t, { path: 'a', code: 'MIN', params: { kind: 'date', limit: '2026-01-01' } })).toBe('Must be on or after 2026-01-01.');
    expect(errorText(t, { path: 'a', code: 'MIN', params: { kind: 'brand-new', limit: 1 } })).toBe('Too small.');
  });
  it('errorText: engine 1.1.0 codes READ_ONLY (+ reason APPROVED), TOO_COMPLEX, UNSAFE_PATTERN, INVALID_PATTERN, INVALID_KEY in en / hi / mr', async () => {
    const t = i18n.t.bind(i18n);
    const codes = ['READ_ONLY', 'TOO_COMPLEX', 'UNSAFE_PATTERN', 'INVALID_PATTERN', 'INVALID_KEY'];
    for (const lng of ['en', 'hi', 'mr']) {
      await act(async () => {
        await i18n.changeLanguage(lng);
      });
      const unknown = t('forms.error.UNKNOWN');
      const seen = new Set<string>();
      for (const code of codes) {
        const text = errorText(t, { path: '', code });
        expect([lng, code, text]).toEqual([lng, code, t(`forms.error.${code}`)]);
        expect(text).not.toBe(unknown);
        seen.add(text);
      }
      expect(seen.size).toBe(codes.length);
      const approved = errorText(t, { path: 'amount', code: 'READ_ONLY', params: { reason: 'APPROVED' } });
      expect(approved).toBe(t('forms.error.READ_ONLY_APPROVED'));
      expect(approved).not.toBe(t('forms.error.READ_ONLY'));
      // §11.9.3: the auto-numbered field (server-written) has its own text.
      const auto = errorText(t, { path: 'assetNo', code: 'READ_ONLY', params: { reason: 'AUTO_NUMBER' } });
      expect(auto).toBe(t('forms.error.READ_ONLY_AUTO_NUMBER'));
      expect(auto).not.toBe(t('forms.error.READ_ONLY'));
      expect(t('forms.autoNumberAssigned')).not.toBe('forms.autoNumberAssigned');
      // A lock reason the app does not know yet → the plain read-only text.
      expect(errorText(t, { path: 'amount', code: 'READ_ONLY', params: { reason: 'NEW_REASON' } })).toBe(t('forms.error.READ_ONLY'));
    }
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(errorText(t, { path: 'amount', code: 'READ_ONLY', params: { reason: 'APPROVED' } })).toBe('This value was approved and cannot be changed now.');
  });
  it('readOnly / readOnlyIf fields are rendered read-only (the server answers READ_ONLY if they are changed)', () => {
    const ro: FormSchema = {
      schemaVersion: 1,
      fields: [
        { key: 'locked', type: 'text', labels: { en: 'Locked' }, readOnly: true },
        { key: 'qty', type: 'number', labels: { en: 'Qty' } },
        { key: 'price', type: 'number', labels: { en: 'Price' }, readOnlyIf: { '>': [{ var: 'qty' }, 5] } },
      ],
    };
    const view = render(<FormRenderer schema={ro} values={{ locked: 'A', qty: 9, price: 10 }} onChange={() => undefined} />);
    expect(screen.getByTestId('form-locked')).toHaveProp('accessibilityLabel', 'Locked: A');
    expect(screen.getByTestId('form-price')).toHaveProp('accessibilityLabel', 'Price: 10');
    view.rerender(<FormRenderer schema={ro} values={{ locked: 'A', qty: 1, price: 10 }} onChange={() => undefined} />);
    expect(screen.getByTestId('form-locked')).toHaveProp('accessibilityLabel', 'Locked: A');
    expect(screen.getByTestId('form-price').props.accessibilityLabel).not.toBe('Price: 10');
  });
  it('auto-numbered field (§11.9.3): read-only, "Assigned automatically" until the server numbers it', () => {
    const sch: FormSchema = { schemaVersion: 1, fields: [{ key: 'assetNo', type: 'text', labels: { en: 'Asset no.' } }, { key: 'name', type: 'text', labels: { en: 'Name' } }] };
    const view = render(<FormRenderer schema={sch} values={{}} onChange={() => undefined} autoNumberField="assetNo" />);
    expect(screen.getByTestId('form-assetNo')).toHaveProp('accessibilityLabel', 'Asset no.: Assigned automatically');
    view.rerender(<FormRenderer schema={sch} values={{ assetNo: 'AST-2026-00042' }} onChange={() => undefined} autoNumberField="assetNo" />);
    expect(screen.getByTestId('form-assetNo')).toHaveProp('accessibilityLabel', 'Asset no.: AST-2026-00042');
    // Other fields stay editable.
    expect(screen.getByTestId('form-name').props.accessibilityLabel).not.toBe('Name: Not filled');
  });
  it('$ctx (§11.9.4): role- and channel-bound fields follow the signed-in role keys and channel MOBILE', () => {
    const sch: FormSchema = {
      schemaVersion: 1,
      fields: [
        { key: 'cost', type: 'number', labels: { en: 'Cost' }, visibleIf: { in: ['MANAGER', { var: '$ctx.roles' }] } },
        { key: 'webOnly', type: 'text', labels: { en: 'Web only' }, visibleIf: { '==': [{ var: '$ctx.channel' }, 'WEB'] } },
        { key: 'onPhone', type: 'text', labels: { en: 'On phone' }, visibleIf: { '==': [{ var: '$ctx.channel' }, 'MOBILE'] } },
      ],
    };
    const prev = useApp.getState().bootstrap;
    act(() => useApp.setState({ bootstrap: { user: { id: 'u1' }, roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field' }] } as never }));
    const view = render(<FormRenderer schema={sch} values={{}} onChange={() => undefined} />);
    expect(screen.queryByTestId('form-cost')).toBeNull();
    expect(screen.queryByTestId('form-webOnly')).toBeNull();
    expect(screen.getByTestId('form-onPhone')).toBeTruthy();
    act(() => useApp.setState({ bootstrap: { user: { id: 'u1' }, roles: [{ key: 'MANAGER', name: 'Manager' }] } as never }));
    view.rerender(<FormRenderer schema={sch} values={{}} onChange={() => undefined} />);
    expect(screen.getByTestId('form-cost')).toBeTruthy();
    expect(screen.queryByTestId('form-webOnly')).toBeNull();
    act(() => useApp.setState({ bootstrap: prev }));
  });
  it('formatNumber in Indian grouping', () => {
    expect(formatNumber(1234567.5, 'en', { type: 'currency' }, 'INR')).toBe('INR 12,34,567.50');
  });
});

describe('review H1: `today` is the organization\'s day (tenant time zone), not the device date', () => {
  const sch: FormSchema = {
    schemaVersion: 1,
    fields: [
      { key: 'on', type: 'date', labels: { en: 'Visit date' } },
      { key: 'age', type: 'calculated', labels: { en: 'Days ago' }, expression: { daysBetween: [{ var: 'on' }, { today: [] }] } },
      { key: 'todayOnly', type: 'text', labels: { en: 'Today flag' }, visibleIf: { '==': [{ today: [] }, '2026-12-17'] } },
      { key: 'yesterdayOnly', type: 'text', labels: { en: 'UTC flag' }, visibleIf: { '==': [{ today: [] }, '2026-12-16'] } },
    ],
  };
  afterEach(() => jest.useRealTimers());

  it('orgDayOf / orgTimeZone: 23:00 UTC is already the next day in Asia/Kolkata; documented fallback', () => {
    const at = new Date('2026-12-16T23:00:00Z');
    expect(orgDayOf('Asia/Kolkata', at)).toBe('2026-12-17');
    expect(orgDayOf('UTC', at)).toBe('2026-12-16');
    expect(orgDayOf('America/New_York', at)).toBe('2026-12-16');
    expect(orgTimeZone({ tenant: { timezone: 'America/New_York' } })).toBe('America/New_York');
    expect(orgTimeZone({ tenant: {} }, { tenant: { timezone: 'Asia/Dubai' } })).toBe('Asia/Dubai');
    expect(orgTimeZone(null)).toBe(DEFAULT_ORG_TIME_ZONE);
    expect(orgTimeZone({ tenant: { timezone: 'Not/AZone' } })).toBe('Asia/Kolkata');
  });

  it('fake clock at 23:00 UTC, org in Asia/Kolkata: the renderer evaluates `today` as 2026-12-17', () => {
    jest.useFakeTimers({ now: new Date('2026-12-16T23:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const prev = useApp.getState().bootstrap;
    act(() => useApp.setState({ bootstrap: { user: { id: 'u1' }, roles: [], tenant: { timezone: 'Asia/Kolkata' } } as never }));
    render(<FormRenderer schema={sch} values={{ on: '2026-12-16' }} onChange={() => undefined} showErrors />);
    expect(screen.getByTestId('form-todayOnly')).toBeTruthy();
    expect(screen.queryByTestId('form-yesterdayOnly')).toBeNull();
    // daysBetween(visit date, today): one day on the organization's calendar (0 with the UTC date).
    expect(screen.getByTestId('form-age')).toHaveProp('accessibilityLabel', 'Days ago: 1');
    act(() => useApp.setState({ bootstrap: prev }));
  });

  it('same clock, org in UTC: the day is 2026-12-16', () => {
    jest.useFakeTimers({ now: new Date('2026-12-16T23:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const prev = useApp.getState().bootstrap;
    act(() => useApp.setState({ bootstrap: { user: { id: 'u1' }, roles: [], tenant: { timezone: 'UTC' } } as never }));
    render(<FormRenderer schema={sch} values={{}} onChange={() => undefined} />);
    expect(screen.getByTestId('form-yesterdayOnly')).toBeTruthy();
    expect(screen.queryByTestId('form-todayOnly')).toBeNull();
    act(() => useApp.setState({ bootstrap: prev }));
  });
});

describe('review H2: reviewMode renders what the requester submitted', () => {
  const sch: FormSchema = {
    schemaVersion: 1,
    fields: [
      { key: 'sec', type: 'section', labels: { en: 'Sales only' }, visibleIf: { in: ['SALES', { var: '$ctx.roles' }] } },
      { key: 'discount', type: 'number', labels: { en: 'Discount' }, required: true, visibleIf: { in: ['SALES', { var: '$ctx.roles' }] } },
      { key: 'emptyHidden', type: 'text', labels: { en: 'Empty hidden' }, visibleIf: { in: ['SALES', { var: '$ctx.roles' }] } },
      { key: 'sec2', type: 'section', labels: { en: 'Totals' } },
      { key: 'qty', type: 'number', labels: { en: 'Qty' }, required: true },
      { key: 'total', type: 'calculated', labels: { en: 'Total' }, expression: { '*': [{ var: 'qty' }, { var: '$ctx.roles.length' }] } },
    ],
  };
  const values = { discount: 12, qty: 3, total: 42 };

  it('a role-bound field with a stored value is shown to an approver without that role; stored calculated value, no required marks', () => {
    const prev = useApp.getState().bootstrap;
    act(() => useApp.setState({ bootstrap: { user: { id: 'u2' }, roles: [{ key: 'MANAGER', name: 'Manager' }] } as never }));
    const view = render(<FormRenderer schema={sch} values={values} readOnly />);
    // Plain read-only uses the approver's $ctx: the SALES-only field is hidden.
    expect(screen.queryByTestId('form-discount')).toBeNull();
    view.rerender(<FormRenderer schema={sch} values={values} reviewMode />);
    expect(screen.getByTestId('form-discount')).toHaveProp('accessibilityLabel', 'Discount: 12');
    expect(screen.getByTestId('form-sec')).toBeTruthy(); // its section, because a field under it is shown
    expect(screen.queryByTestId('form-emptyHidden')).toBeNull(); // hidden for me and nothing stored
    expect(screen.getByTestId('form-total')).toHaveProp('accessibilityLabel', 'Total: 42'); // stored, not 3 × 1
    expect(screen.getByTestId('form-qty')).toHaveProp('accessibilityLabel', 'Qty: 3');
    expect(screen.queryByText(/\*/)).toBeNull();
    act(() => useApp.setState({ bootstrap: prev }));
  });
});

describe('simulator M15: a saved photo says its real upload state', () => {
  it('waiting on the phone → "Waiting"; not kept on the phone (server has it) → "Uploaded"', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { actions } = require('../core/app') as typeof import('../core/app');
    const state = jest.spyOn(actions, 'fileState').mockImplementation(async (id: string) => (id === 'f-wait' ? { status: 'PENDING_UPLOAD', localUri: 'bp-doc://evidence/f-wait.jpg' } : null));
    render(<Harness initial={{ pic: ['f-wait', 'f-done'] }} />);
    await act(async () => undefined);
    expect(await screen.findByText(i18n.t('files.state.PENDING_UPLOAD'))).toBeTruthy();
    expect(screen.getByText(i18n.t('forms.media.uploaded'))).toBeTruthy();
    expect(screen.getByTestId('form-pic-file-0-state')).toHaveProp('accessibilityLabel', i18n.t('files.state.PENDING_UPLOAD'));
    state.mockRestore();
  });
});

describe('simulator low: the calendar starts on the organization week start', () => {
  it('Monday-first / Sunday-first grids', () => {
    // 1 Dec 2026 is a Tuesday: Monday-first → one blank; Sunday-first → two blanks
    expect(monthWeeks(2026, 12, 1)[0]).toEqual([null, 1, 2, 3, 4, 5, 6]);
    expect(monthWeeks(2026, 12, 7)[0]).toEqual([null, null, 1, 2, 3, 4, 5]);
    expect(monthWeeks(2026, 11, 1)[0]).toEqual([null, null, null, null, null, null, 1]);
  });
});

describe('simulator low: Devanagari headings and one digit style', () => {
  it('large headings get room for tall marks in Hindi / Marathi; numbers use Latin digits in every language', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { headingLineHeight } = require('../ui/theme') as typeof import('../ui/theme');
    expect(headingLineHeight(30, 'mr')).toBe(45);
    expect(headingLineHeight(30, 'hi')).toBe(45);
    expect(headingLineHeight(30, 'en')).toBe(38);
    expect(formatNumber(1234.5, 'mr', { type: 'decimal' } as never)).toBe('1,234.5');
    expect(formatNumber(12, 'hi', { type: 'number' })).toBe('12');
  });
});
