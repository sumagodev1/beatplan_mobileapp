import { clearLocalData, type WipeKeys } from '../core/security/wipe';

const KEYS: WipeKeys = {
  sessionSecure: ['access', 'refresh'],
  wipeSecure: ['dbKey'],
  sessionKv: ['bootstrap', 'me'],
  wipeKv: ['orgCode', 'lastUserId'],
};
type Fn = jest.Mock<Promise<void>, [string?]>;
function deps(over: Partial<Record<'destroyDatabase' | 'clearDatabase' | 'removeSecure' | 'removeKv', Fn>> = {}) {
  const ok = (): Fn => jest.fn(async () => undefined);
  return { destroyDatabase: ok(), clearDatabase: ok(), removeSecure: ok(), removeKv: ok(), ...over };
}

describe('device revoked clean-up', () => {
  it('wipe=true destroys the DB file and removes tokens, DB key, cached session and org', async () => {
    const d = deps();
    await expect(clearLocalData(true, d, KEYS)).resolves.toEqual({ dbDestroyed: true });
    expect(d.destroyDatabase).toHaveBeenCalledTimes(1);
    expect(d.removeSecure.mock.calls.map((c) => c[0]).sort()).toEqual(['access', 'dbKey', 'refresh']);
    expect(d.removeKv.mock.calls.map((c) => c[0]).sort()).toEqual(['bootstrap', 'lastUserId', 'me', 'orgCode']);
  });

  it('wipe=false signs out (tokens + cached profile) but keeps the encrypted DB, its key and the org', async () => {
    const d = deps();
    await expect(clearLocalData(false, d, KEYS)).resolves.toEqual({ dbDestroyed: false });
    expect(d.destroyDatabase).not.toHaveBeenCalled();
    expect(d.clearDatabase).not.toHaveBeenCalled();
    expect(d.removeSecure.mock.calls.map((c) => c[0]).sort()).toEqual(['access', 'refresh']);
    expect(d.removeKv.mock.calls.map((c) => c[0]).sort()).toEqual(['bootstrap', 'me']);
  });

  it('falls back to deleting every row when the DB file cannot be deleted', async () => {
    const d = deps({ destroyDatabase: jest.fn(async () => Promise.reject(new Error('locked'))) as Fn });
    await expect(clearLocalData(true, d, KEYS)).resolves.toEqual({ dbDestroyed: false });
    expect(d.clearDatabase).toHaveBeenCalledTimes(1);
    expect(d.removeSecure).toHaveBeenCalledWith('dbKey');
  });

  it('one failing key never stops the others from being removed', async () => {
    const d = deps({ removeSecure: jest.fn(async (k?: string) => (k === 'access' ? Promise.reject(new Error('x')) : undefined)) as Fn });
    await clearLocalData(true, d, KEYS);
    expect(d.removeSecure).toHaveBeenCalledWith('refresh');
    expect(d.removeSecure).toHaveBeenCalledWith('dbKey');
  });
});
