/**
 * P10-MS22 — may this app send simulated evidence (a simulator's test photo, made-up background positions)? One answer
 * for both. Always to the built-in mock API. To a live API only when a developer tests against this very computer:
 * a development build AND an API host that is this machine. Staging, LAN addresses and every release build: never.
 */
export type SimulationContext = {
  apiMode: string;
  apiBaseUrl: string;
  /** `__DEV__`: false in every release build, whatever its configuration says. */
  devBuild: boolean;
  platform: string;
  /** false on a simulator / emulator. */
  isDevice: boolean;
};

const THIS_COMPUTER: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];
/** What an Android emulator calls the computer it runs on; anywhere else it is an ordinary LAN address. */
const EMULATOR_HOST = '10.0.2.2';

/** Compares the parsed host name exactly (never a part of the text). */
export function isThisComputer(apiBaseUrl: string, on: Pick<SimulationContext, 'platform' | 'isDevice'>): boolean {
  // An address with a user part or a backslash can be read as another host by another parser: never trusted.
  if (/[@\\]/.test(apiBaseUrl)) return false;
  let url: URL;
  try {
    url = new URL(apiBaseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  return THIS_COMPUTER.includes(host) || (host === EMULATOR_HOST && on.platform === 'android' && !on.isDevice);
}

export function simulationAllowed(c: SimulationContext): boolean {
  if (c.apiMode === 'mock') return true;
  return c.devBuild && isThisComputer(c.apiBaseUrl, c);
}
