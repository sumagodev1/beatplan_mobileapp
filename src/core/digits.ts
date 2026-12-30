/**
 * Sim run 2 L7: one kind of digits in every language. The texts use Latin digits; some platforms' Intl ignores the
 * `-u-nu-latn` locale extension for Marathi / Hindi and formats dates, times and amounts with Devanagari digits, so a
 * screen mixed "२३ डिसें" with "2 of 5". Every formatted value goes through this.
 */
const ZERO = [0x0966 /* Devanagari */, 0x09e6 /* Bengali */, 0x0a66 /* Gurmukhi */, 0x0ae6 /* Gujarati */, 0x0be6 /* Tamil */, 0x0c66 /* Telugu */, 0x0ce6 /* Kannada */, 0x0d66 /* Malayalam */, 0x0660 /* Arabic-Indic */, 0x06f0];
const NON_LATIN = new RegExp(`[${ZERO.map((z) => `\\u${z.toString(16).padStart(4, '0')}-\\u${(z + 9).toString(16).padStart(4, '0')}`).join('')}]`, 'g');

export function latinDigits(text: string): string {
  return text.replace(NON_LATIN, (c) => {
    const code = c.charCodeAt(0);
    const zero = ZERO.find((z) => code >= z && code <= z + 9)!;
    return String(code - zero);
  });
}

/**
 * Look on the simulator (2026-12-30): the language data groups money in Marathi in thousands ("₹800,000") but its plain
 * numbers the Indian way ("8,00,000"), so one screen showed both. Money in Marathi is formatted as in Hindi: the same
 * sign, the same place, the Indian groups.
 */
export const moneyTag = (tag: string): string => (tag.startsWith('mr') ? 'hi-IN' : tag);
