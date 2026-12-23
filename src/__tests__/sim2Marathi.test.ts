/** Sim run 2 L7: Marathi shows one kind of digits, and "रजेसाठी" (the oblique form), not "रजा साठी". */
import i18n, { formatDay, formatCount, setTenantTerminology } from '../i18n';
import { latinDigits } from '../core/digits';

afterEach(async () => {
  jest.restoreAllMocks();
  setTenantTerminology({});
  await i18n.changeLanguage('en');
});

test('latinDigits maps Indian-script digits, leaves everything else', () => {
  expect(latinDigits('२३ डिसें · ১২ · 4')).toBe('23 डिसें · 12 · 4');
});

test('a platform Intl that ignores -u-nu-latn still gives Latin digits on dates and numbers', () => {
  const Real = Intl.DateTimeFormat;
  const RealN = Intl.NumberFormat;
  // what the simulator showed: Devanagari digits from the platform for mr
  jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(((tag: string, o?: Intl.DateTimeFormatOptions) => new Real(String(tag).replace('-u-nu-latn', '-u-nu-deva'), o)) as never);
  jest.spyOn(Intl, 'NumberFormat').mockImplementation(((tag: string, o?: Intl.NumberFormatOptions) => new RealN(String(tag).replace('-u-nu-latn', '-u-nu-deva'), o)) as never);
  expect(new Real('mr-IN-u-nu-deva', { day: 'numeric' }).format(new Date(Date.UTC(2026, 11, 23)))).toMatch(/[०-९]/); // the platform's answer
  const day = formatDay('2026-12-23', 'mr');
  expect(day).toMatch(/23/);
  expect(day).not.toMatch(/[०-९]/);
  expect(formatCount(1234, 'mr')).not.toMatch(/[०-९]/);
});

test('रजेसाठी with the default term; the organization\'s own term keeps a space', async () => {
  await i18n.changeLanguage('mr');
  expect(i18n.t('leave.apply')).toBe('रजेसाठी अर्ज करा');
  setTenantTerminology({ leave: { en: 'Time off', mr: 'सुट्टी' } } as never);
  expect(i18n.t('leave.apply')).toBe('सुट्टी साठी अर्ज करा');
});
