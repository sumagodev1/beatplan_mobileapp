/**
 * Review of 76ad882: nobody is sent to the web who may not sign in there. A text that names the web has a second wording
 * (`_phoneOnly`) for people who only use the phone, or stands in the short list below.
 */
import { webChannelAllowed } from '../core/authz';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import i18n, { setWebSignIn, webContext } from '../i18n';

type Tree = { [k: string]: string | Tree };
const flat = (t: Tree, at = ''): [string, string][] => Object.entries(t).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v] as [string, string]] : flat(v, `${at}${k}.`)));
const WEB = /\bweb\b|वेब/i;
/** About the browser itself; the server says the phone is not this person's channel (then the web is); the screen asks first. */
const ASKED_ELSEWHERE = ['gate.webLiveBody', 'errors.CHANNEL_NOT_ALLOWED', 'accountState.CHANNEL_NOT_ALLOWED.body', 'insights.previousWebOnly', 'insights.openReports', 'targetNotice.web'];

afterEach(() => setWebSignIn(true));

describe.each([['en', en], ['hi', hi], ['mr', mr]] as [string, Tree][])('%s', (_lang, tree) => {
  const texts = new Map(flat(tree));
  it('every text that names the web has a wording for people without web sign-in', () => {
    const named = [...texts].filter(([, v]) => WEB.test(v)).map(([k]) => k);
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((k) => !texts.has(`${k}_phoneOnly`) && !ASKED_ELSEWHERE.includes(k))).toEqual([]);
  });
  it('that wording does not name the web', () => {
    expect([...texts].filter(([k, v]) => k.endsWith('_phoneOnly') && WEB.test(v))).toEqual([]);
  });
});

it('the wording follows the channels of the person; an older server names none: as before', () => {
  const text = (channels?: ('WEB' | 'MOBILE')[]) => {
    setWebSignIn(webChannelAllowed({ channels }));
    return i18n.t('approvals.moreOnWeb', webContext());
  };
  expect(text(['MOBILE'])).toBe(en.approvals.moreOnWeb_phoneOnly);
  expect(text(['WEB', 'MOBILE'])).toBe(en.approvals.moreOnWeb);
  expect(text(['MOBILE'])).toBe(en.approvals.moreOnWeb_phoneOnly);
  expect(text(undefined)).toBe(en.approvals.moreOnWeb);
});
it('a text without a second wording stays as it is', () => {
  setWebSignIn(false);
  expect(i18n.t('common.retry', webContext())).toBe(en.common.retry);
});
