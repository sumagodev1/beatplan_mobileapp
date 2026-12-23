/**
 * Simulator run M3 — evidence bytes on the phone. Captured photos / signatures / documents live under
 * `<documents>/evidence` (and may still sit in `<cache>/evidence` while being prepared); a wipe on logout removes both
 * folders and every other file a local file reference points to inside the app's own storage. Nothing outside the
 * app sandbox is ever touched (a picker's content:// or a shared library URI is not ours to delete).
 */
import { Directory, File, Paths } from 'expo-file-system';

export const EVIDENCE_DIR = 'evidence';

export type LocalFs = {
  /** Roots of the app's own storage (documents, cache[, tmp]) as file:// URIs ending with '/'. */
  roots(): string[];
  deleteDirectory(root: 'document' | 'cache', name: string): void;
  /**
   * Simulator H3: removes everything inside the app's cache / temporary folder (picker originals, resized photos,
   * signature snapshots in tmp/ReactNative, document picks, an old URL cache), keeping the folder itself.
   */
  clearDirectory?(root: 'cache' | 'tmp'): void;
  deleteFile(uri: string): void;
  /** file:// URIs of the files directly in `<root>/<name>` (none when the folder does not exist). */
  listDirectory?(root: 'document' | 'cache', name: string): string[];
};

/**
 * Review M8: temporary copies other modules leave in the app's cache (picker originals may still carry EXIF GPS,
 * resized photos, document picks, drawn signatures). Removed on every wipe (logout / user switch / revoke).
 */
export const CACHE_TEMP_DIRS = ['ImagePicker', 'ImageManipulator', 'DocumentPicker', 'Camera', 'signatures', EVIDENCE_DIR] as const;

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
  clearDirectory(root) {
    const uri = root === 'cache' ? Paths.cache.uri : tmpRootOf(Paths.cache.uri);
    if (!uri) return;
    const dir = new Directory(uri);
    if (!dir.exists) return;
    for (const e of dir.list()) {
      try {
        e.delete();
      } catch {
        // in use by the system: left for the next wipe
      }
    }
  },
  deleteDirectory(root, name) {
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

/** Inside the app's own storage? (file:// under documents or cache; never other apps' or the gallery's files.) */
export function isOwnFile(uri: string, roots: readonly string[]): boolean {
  if (!uri.startsWith('file://') || uri.includes('/../')) return false;
  return roots.some((r) => r && uri.startsWith(r.endsWith('/') ? r : `${r}/`));
}

/**
 * Remove the evidence folders and the referenced own files. Never throws (logout must finish); returns how many
 * deletions failed, for the caller's log.
 */
/** `folders: false` deletes only the listed own files (one removed change), not the whole evidence folders. */
export function wipeEvidenceFiles(fs: LocalFs, localUris: readonly string[], opts: { folders?: boolean } = {}): number {
  let failed = 0;
  const attempt = (fn: () => void) => {
    try {
      fn();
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
    attempt(() => fs.deleteDirectory('document', EVIDENCE_DIR));
    for (const dir of CACHE_TEMP_DIRS) attempt(() => fs.deleteDirectory('cache', dir));
    // Simulator H3: every other copy in the cache and temporary folders goes too.
    if (fs.clearDirectory) {
      attempt(() => fs.clearDirectory!('cache'));
      attempt(() => fs.clearDirectory!('tmp'));
    }
  }
  return failed;
}

/**
 * Simulator low: the HTTP response cache an older build left behind (iOS NSURLCache keeps it in
 * `Library/Caches/<bundle id>/`, OkHttp in `cache/http-cache`) may hold signed file URLs with tokens. Removed once on
 * upgrade (logout and wipe already empty the whole cache folder). Never throws; returns how many deletions failed.
 */
export function clearLegacyUrlCache(fs: LocalFs, appId: string | null): number {
  let failed = 0;
  for (const name of [appId, 'http-cache']) {
    if (!name || !/^[\w.-]+$/.test(name)) continue;
    try {
      fs.deleteDirectory('cache', name);
    } catch {
      failed += 1;
    }
  }
  return failed;
}

/**
 * Review 2 no. 15: Android's image loader (Fresco) writes every picture it downloads to `<cache>/image_cache`, whatever
 * the server's cache headers say, and React Native has no switch for it. Pictures behind short-lived links must not stay
 * on the phone: the folder goes when their page opens and closes and at app start (the loader makes a new one). iOS has
 * no such folder (its URL cache is off, plugins/withNoHttpCache.js).
 */
const PICTURE_CACHE_DIR = 'image_cache';
export function clearPictureCache(fs: LocalFs): void {
  try {
    fs.deleteDirectory('cache', PICTURE_CACHE_DIR);
  } catch {
    // in use: tried again at the next occasion
  }
}

/**
 * Review M8: files in `<documents>/evidence` that nothing refers to any more (a cancelled capture, a removed photo, a
 * discarded draft, an upload whose local copy could not be deleted). Run at app start, before any screen can be
 * capturing. `keep` = every local URI still referenced (file rows not uploaded yet, drafts). Returns how many went.
 */
export function sweepEvidence(fs: LocalFs, keep: readonly string[]): number {
  clearPictureCache(fs);
  let removed = 0;
  let present: string[] = [];
  try {
    present = fs.listDirectory?.('document', EVIDENCE_DIR) ?? [];
  } catch {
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
