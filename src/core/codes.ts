/**
 * A technical code (MISSED_CHECK_IN, NO_FIX), not something a person typed. Screens never show one as text: they use its
 * label or a general word. Only codes with an underscore count: a single word in capitals ("URGENT") may be typed text.
 */
export function isCode(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(v);
}
