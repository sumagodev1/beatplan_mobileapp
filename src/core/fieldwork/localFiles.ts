/**
 * Simulator run M3 — evidence bytes on the phone. Captured photos / signatures / documents live under
 * `<documents>/evidence` (and may still sit in `<cache>/evidence` while being prepared); a wipe on logout removes both
 * folders and every other file a local file reference points to inside the app's own storage. Nothing outside the
 * app sandbox is ever touched (a picker's content:// or a shared library URI is not ours to delete).
 */
import { Directory, File, Paths } from 'expo-file-system';
import { TILE_CACHE_DIR } from '../map/provider';

export const EVIDENCE_DIR = 'evidence';

export type LocalFs = {
  /** Roots of the app's own storage (documents, cache[, tmp]) as file:// URIs ending with '/'. */
  roots(): string[];
  /**
   * Only our own folders: `<documents>/evidence` (made again by every capture that stores a file) and, Phase 11,
   * `<cache>/map-tiles` (react-native-maps makes it again before each tile; its folder names tell which areas were shown).
   */
  deleteDirectory(root: 'document' | 'cache', name: string): void;
  /**
   * Simulator H3 / round 7 S1: removes every FILE inside `<root>` (or `<root>/<name>`) and in all folders below it, and
   * keeps every folder. Libraries make their folders in the cache and the temporary folder; some only once per app
   * start (React Native's tmp/ReactNative, where a signature snapshot goes), so a folder must never be removed.
   * Phase 11: a file that cannot be deleted is tried once more at the end; returns how many still could not be.
   */
  emptyDirectory(root: 'cache' | 'tmp', name?: string): number | void;
  /** Round 7 S1: makes `<tmp>/<name>` if it is missing (no-op on Android, which has no separate temporary folder). */
  ensureDirectory?(root: 'tmp', name: string): void;
  deleteFile(uri: string): void;
  /** file:// URIs of the files directly in `<root>/<name>` (none when the folder does not exist). */
  listDirectory?(root: 'document' | 'cache', name: string): string[];
};

/**
 * Review M8: temporary copies other modules leave in the app's cache (picker originals may still carry EXIF GPS,
 * resized photos, document picks, drawn signatures). Removed on every wipe (logout / user switch / revoke).
 */
export const CACHE_TEMP_DIRS = ['ImagePicker', 'ImageManipulator', 'DocumentPicker', 'Camera', 'signatures', EVIDENCE_DIR] as const;

/** Round 7 S1: React Native makes `<tmp>/ReactNative` once per app start (RCTTempFilePath); view-shot writes there. */
export const RN_TMP_DIR = 'ReactNative';

/** iOS keeps NSTemporaryDirectory (`<container>/tmp/`) next to `Library/Caches/`; Android has no separate one. */
export function tmpRootOf(cacheUri: string): string | null {
  const m = /^(.*\/)Library\/Caches\/?$/.exec(cacheUri);
  return m ? `${m[1]}tmp/` : null;
}

export const nativeFs: LocalFs = {
  roots: () => {
    const tmp = tmpRootOf(Paths.cache.uri);
    return tmp ? [Paths.document.uri, Paths.cache.uri, tmp] : [Paths.document.uri, Paths.cache.uri];
  },
  emptyDirectory(root, name) {
    const base = root === 'cache' ? Paths.cache.uri : tmpRootOf(Paths.cache.uri);
    if (!base) return;
    const dir = name ? new Directory(base, name) : new Directory(base);
    if (!dir.exists) return 0;
    const stuck: File[] = [];
    const unread: Directory[] = [];
    emptyTree(dir, stuck, unread);
    // Phase 11: in use a moment ago (the system writing it) — one more try, then counted
    return stuck.filter((f) => {
      try {
        if (f.exists) f.delete();
        return false;
      } catch {
        return true;
      }
    }).length + unread.filter((d) => d.exists).length; // review of 7eb7d14 (2): a folder that could not be read counts
  },
  ensureDirectory(root, name) {
    const base = root === 'tmp' ? tmpRootOf(Paths.cache.uri) : null;
    if (!base) return;
    const dir = new Directory(base, name);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  },
  deleteDirectory(root, name) {
    if (root === 'cache' && name !== TILE_CACHE_DIR) return;
    const dir = new Directory(root === 'document' ? Paths.document : Paths.cache, name);
    if (dir.exists) dir.delete();
  },
  deleteFile(uri) {
    const f = new File(uri);
    if (f.exists) f.delete();
  },
  listDirectory(root, name) {
    const dir = new Directory(root === 'document' ? Paths.document : Paths.cache, name);
    if (!dir.exists) return [];
    return dir.list().filter((e): e is File => e instanceof File).map((f) => f.uri);
  },
};

/**
 * Every file below `dir` goes; every folder (a library may need it until the next app start) stays. Review of 7eb7d14
 * (2): a folder that cannot be read is noted and the rest goes on (never one folder stopping the wipe of the others).
 */
function emptyTree(dir: Directory, stuck: File[], unread: Directory[], depth = 0): void {
  if (depth > 32) return;
  for (const e of dir.list()) {
    if (e instanceof Directory) {
      try {
        emptyTree(e, stuck, unread, depth + 1);
      } catch {
        unread.push(e);
      }
    } else {
      try {
        e.delete();
      } catch {
        stuck.push(e); // in use by the system: tried again at the end (emptyDirectory)
      }
    }
  }
}

/** Inside the app's own storage? (file:// under documents or cache; never other apps' or the gallery's files.) */
export function isOwnFile(uri: string, roots: readonly string[]): boolean {
  if (!uri.startsWith('file://') || uri.includes('/../')) return false;
  return roots.some((r) => r && uri.startsWith(r.endsWith('/') ? r : `${r}/`));
}

/**
 * Remove the evidence folders and the referenced own files. Never throws (logout must finish); returns how many
 * deletions failed, for the caller's log.
 */
/**
 * `folders: false` deletes only the listed own files (one removed change), not the whole evidence folders.
 * `evidence: false` leaves `<documents>/evidence` itself alone (the temporary folders are still emptied): for a wipe
 * repeated later, when somebody may have taken photos since (second review of 7eb7d14..db2af86).
 */
export function wipeEvidenceFiles(fs: LocalFs, localUris: readonly string[], opts: { folders?: boolean; evidence?: boolean } = {}): number {
  let failed = 0;
  const attempt = (fn: () => number | void) => {
    try {
      failed += Number(fn() ?? 0);
    } catch {
      failed += 1;
    }
  };
  let roots: string[] = [];
  attempt(() => {
    roots = fs.roots();
  });
  for (const uri of new Set(localUris)) if (isOwnFile(uri, roots)) attempt(() => fs.deleteFile(uri));
  if (opts.folders !== false) {
    if (opts.evidence !== false) attempt(() => fs.deleteDirectory('document', EVIDENCE_DIR));
    for (const dir of CACHE_TEMP_DIRS) attempt(() => fs.emptyDirectory('cache', dir));
    // Simulator H3: every other copy in the cache and temporary folders goes too — the files, never the folders
    // (round 7 S1: tmp/ReactNative is made once per app start; without it no signature could be saved).
    attempt(() => fs.emptyDirectory('cache'));
    // Phase 11: the map tile folders go too (their names <zoom>/<x> tell which areas were shown)
    attempt(() => fs.deleteDirectory('cache', TILE_CACHE_DIR));
    attempt(() => fs.emptyDirectory('tmp'));
    if (fs.ensureDirectory) attempt(() => fs.ensureDirectory!('tmp', RN_TMP_DIR));
  }
  return failed;
}

/**
 * Simulator low: the HTTP response cache an older build left behind (iOS NSURLCache keeps it in
 * `Library/Caches/<bundle id>/`, OkHttp in `cache/http-cache`) may hold signed file URLs with tokens. Emptied once on
 * upgrade (logout and wipe already empty the whole cache folder; the folders stay, round 7 S1). Never throws; returns how many deletions failed.
 */
export function clearLegacyUrlCache(fs: LocalFs, appId: string | null): number {
  let failed = 0;
  for (const name of [appId, 'http-cache']) {
    if (!name || !/^[\w.-]+$/.test(name)) continue;
    try {
      failed += Number(fs.emptyDirectory('cache', name) ?? 0);
    } catch {
      failed += 1;
    }
  }
  return failed;
}

/**
 * Review 2 no. 15: Android's image loader (Fresco) writes every picture it downloads to `<cache>/image_cache`, whatever
 * the server's cache headers say, and React Native has no switch for it. Pictures behind short-lived links must not stay
 * on the phone: its files go when their page opens and closes and at app start (round 7 S1: the folders stay, the
 * loader keeps using them). iOS has no such folder (its URL cache is off, plugins/withNoHttpCache.js).
 */
const PICTURE_CACHE_DIR = 'image_cache';
export function clearPictureCache(fs: LocalFs): void {
  try {
    fs.emptyDirectory('cache', PICTURE_CACHE_DIR);
  } catch {
    // in use: tried again at the next occasion
  }
}

/**
 * Review M8: files in `<documents>/evidence` that nothing refers to any more (a cancelled capture, a removed photo, a
 * discarded draft, an upload whose local copy could not be deleted). Run at app start, before any screen can be
 * capturing. `keep` = every local URI still referenced (file rows not uploaded yet, drafts). Returns how many went.
 */
export function sweepEvidence(fs: LocalFs, keep: readonly string[], report?: { left: number }): number {
  clearPictureCache(fs);
  let removed = 0;
  let present: string[] = [];
  try {
    present = fs.listDirectory?.('document', EVIDENCE_DIR) ?? [];
  } catch {
    if (report) report.left += 1; // third review of 12f7f38 (8): not known what is there → not clean
    return 0;
  }
  const kept = new Set(keep);
  for (const uri of present) {
    if (kept.has(uri)) continue;
    try {
      fs.deleteFile(uri);
      removed++;
    } catch {
      // tried again at the next start
      if (report) report.left += 1;
    }
  }
  return removed;
}

/** A capture's temporary source (picker / manipulator / signature copy in our cache) once it has been copied. */
export function deleteTempSource(fs: LocalFs, uri: string, target: string): boolean {
  if (uri === target) return false;
  let roots: string[] = [];
  try {
    roots = fs.roots();
  } catch {
    return false;
  }
  const temp = roots.slice(1).filter(Boolean); // cache (+ tmp on iOS); never documents
  if (!temp.length || !isOwnFile(uri, temp)) return false; // a gallery / content:// / documents file is never ours to delete
  try {
    fs.deleteFile(uri);
    return true;
  } catch {
    return false;
  }
}
