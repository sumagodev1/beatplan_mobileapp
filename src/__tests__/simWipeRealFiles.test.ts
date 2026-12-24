/**
 * Simulator H3 / exit criterion 3 — after a revoke or logout NOTHING of the person's captures may remain: evidence,
 * picker originals, resized photos, signature snapshots (tmp/ReactNative), document picks, an old URL cache. Run on
 * REAL files in an iOS-shaped app container (Documents / Library/Caches / tmp) with a Node implementation of the same
 * LocalFs the app uses (nativeFs is expo-file-system, which only runs on a device).
 */
import { clearLegacyUrlCache, deleteTempSource, sweepEvidence, tmpRootOf, wipeEvidenceFiles, type LocalFs } from '../core/fieldwork/localFiles';

type Dirent = { name: string; parentPath: string; isFile(): boolean };
/* eslint-disable @typescript-eslint/no-require-imports -- Node built-ins, test only (no @types/node in this app) */
const fs = require('node:fs') as {
  mkdtempSync(p: string): string; mkdirSync(p: string, o: { recursive: boolean }): void; writeFileSync(p: string, b: string): void; existsSync(p: string): boolean;
  rmSync(p: string, o?: { recursive?: boolean; force?: boolean }): void; readdirSync(p: string): string[];
} & { readdirSync(p: string, o: { recursive: true; withFileTypes: true }): Dirent[] };
const os = require('node:os') as { tmpdir(): string };
const path = require('node:path') as { join(...p: string[]): string; dirname(p: string): string };
/* eslint-enable @typescript-eslint/no-require-imports */

const url = (p: string) => `file://${p}${p.endsWith('/') ? '' : ''}`;
function container() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-wipe-'));
  const docs = path.join(root, 'Documents') + '/';
  const cache = path.join(root, 'Library', 'Caches') + '/';
  const tmp = path.join(root, 'tmp') + '/';
  const put = (p: string, body = 'x') => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    return p;
  };
  const nodeFs: LocalFs = {
    roots: () => {
      const t = tmpRootOf(url(cache));
      return t ? [url(docs), url(cache), t] : [url(docs), url(cache)];
    },
    deleteDirectory: (r, name) => fs.rmSync(path.join(r === 'cache' ? cache : docs, name), { recursive: true, force: true }),
    deleteFile: (u) => fs.rmSync(u.replace(/^file:\/\//, ''), { force: true }),
    // round 7 S1: every file goes, every folder stays (as nativeFs does)
    emptyDirectory: (r, name) => {
      const dir = path.join(r === 'cache' ? cache : tmp, name ?? '');
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) fs.rmSync(path.join(e.parentPath, e.name), { force: true });
    },
    ensureDirectory: (_r, name) => fs.mkdirSync(path.join(tmp, name), { recursive: true }),
    listDirectory: (r, name) => {
      const dir = path.join(r === 'document' ? docs : cache, name);
      return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => url(path.join(dir, f))) : [];
    },
  };
  const files = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
  return { root, docs, cache, tmp, put, nodeFs, files };
}

describe('simulator H3: a wipe leaves no capture behind (real files)', () => {
  it('evidence, picker / manipulator / document copies, signature snapshots and an old URL cache are all gone; nothing outside is touched', () => {
    const c = container();
    const outside = c.put(path.join(os.tmpdir(), `bp-outside-${Date.now()}.jpg`));
    const ev = c.put(path.join(c.docs, 'evidence', 'f1.jpg'));
    c.put(path.join(c.docs, 'evidence', 'orphan.png'));
    c.put(path.join(c.cache, 'ImagePicker', 'original-with-exif.jpg'));
    c.put(path.join(c.cache, 'ImageManipulator', 'resized.jpg'));
    c.put(path.join(c.cache, 'DocumentPicker', 'receipt.pdf'));
    c.put(path.join(c.cache, 'com.sumago.beatplan', 'fsCachedData', 'old-token-response'));
    c.put(path.join(c.tmp, 'ReactNative', 'signature-112.png'));
    const failed = wipeEvidenceFiles(c.nodeFs, [url(ev), url(outside), 'content://media/1']);
    expect(failed).toBe(0);
    expect(c.files(path.join(c.docs, 'evidence'))).toEqual([]);
    expect(c.files(c.cache)).toEqual([]);
    expect(c.files(c.tmp)).toEqual([]);
    expect(fs.existsSync(c.cache)).toBe(true); // the folders themselves stay usable
    expect(fs.existsSync(path.join(c.tmp, 'ReactNative'))).toBe(true); // round 7 S1: made once per app start
    expect(fs.existsSync(outside)).toBe(true); // never outside the app container
    fs.rmSync(outside);
    fs.rmSync(c.root, { recursive: true, force: true });
  });

  it('a signature snapshot in tmp and a picker original in the cache are deleted right after the capture is stored', () => {
    const c = container();
    const sig = c.put(path.join(c.tmp, 'ReactNative', 'sig.png'));
    const pick = c.put(path.join(c.cache, 'ImagePicker', 'p.jpg'));
    const stored = c.put(path.join(c.docs, 'evidence', 's.png'));
    expect(deleteTempSource(c.nodeFs, url(sig), url(stored))).toBe(true);
    expect(deleteTempSource(c.nodeFs, url(pick), url(stored))).toBe(true);
    expect(deleteTempSource(c.nodeFs, url(stored), '')).toBe(false); // documents are never a temp source
    expect(fs.existsSync(sig) || fs.existsSync(pick)).toBe(false);
    expect(fs.existsSync(stored)).toBe(true);
    fs.rmSync(c.root, { recursive: true, force: true });
  });

  it('the start-up sweep removes only unreferenced evidence (real files)', () => {
    const c = container();
    const keep = c.put(path.join(c.docs, 'evidence', 'keep.jpg'));
    const gone = c.put(path.join(c.docs, 'evidence', 'gone.jpg'));
    const picture = c.put(path.join(c.cache, 'image_cache', 'v2.ols100.1', '7', 'signed.cnt')); // review 2 no. 15
    expect(sweepEvidence(c.nodeFs, [url(keep)])).toBe(1);
    expect([fs.existsSync(keep), fs.existsSync(gone), fs.existsSync(picture)]).toEqual([true, false, false]);
    fs.rmSync(c.root, { recursive: true, force: true });
  });

  it('tmp root: iOS container only', () => {
    expect(tmpRootOf('file:///var/mobile/Containers/Data/Application/X/Library/Caches/')).toBe('file:///var/mobile/Containers/Data/Application/X/tmp/');
    expect(tmpRootOf('file:///data/user/0/com.sumago.beatplan/cache/')).toBeNull();
  });
});

describe('simulator low: the older build\'s URL cache goes on upgrade (real files)', () => {
  it('removes Library/Caches/<bundle id> and http-cache once; captures waiting in the cache folder stay', () => {
    const c = container();
    const old = c.put(path.join(c.cache, 'com.sumago.beatplan.dev', 'Cache.db'));
    const blob = c.put(path.join(c.cache, 'com.sumago.beatplan.dev', 'fsCachedData', 'signed-url-response'));
    const ok = c.put(path.join(c.cache, 'http-cache', 'journal'));
    const capture = c.put(path.join(c.cache, 'ImagePicker', 'just-taken.jpg'));
    expect(clearLegacyUrlCache(c.nodeFs, 'com.sumago.beatplan.dev')).toBe(0);
    for (const f of [old, blob, ok]) expect(fs.existsSync(f)).toBe(false);
    expect(fs.existsSync(capture)).toBe(true);
    // a strange id never reaches the file system (no path tricks)
    const spy = jest.spyOn(c.nodeFs, 'emptyDirectory');
    clearLegacyUrlCache(c.nodeFs, '../Documents');
    expect(spy.mock.calls.map((x) => x[1])).toEqual(['http-cache']);
    fs.rmSync(c.root, { recursive: true, force: true });
  });
});
