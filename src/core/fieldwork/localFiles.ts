/**
 * Simulator run M3 — evidence bytes on the phone. Captured photos / signatures / documents live under
 * `<documents>/evidence` (and may still sit in `<cache>/evidence` while being prepared); a wipe on logout removes both
 * folders and every other file a local file reference points to inside the app's own storage. Nothing outside the
 * app sandbox is ever touched (a picker's content:// or a shared library URI is not ours to delete).
 */
import { Directory, File, Paths } from 'expo-file-system';

export const EVIDENCE_DIR = 'evidence';

export type LocalFs = {
  /** Roots of the app's own storage (documents, cache) as file:// URIs ending with '/'. */
  roots(): string[];
  deleteDirectory(root: 'document' | 'cache', name: string): void;
  deleteFile(uri: string): void;
  /** file:// URIs of the files directly in `<root>/<name>` (none when the folder does not exist). */
  listDirectory?(root: 'document' | 'cache', name: string): string[];
};

/**
 * Review M8: temporary copies other modules leave in the app's cache (picker originals may still carry EXIF GPS,
 * resized photos, document picks, drawn signatures). Removed on every wipe (logout / user switch / revoke).
 */
export const CACHE_TEMP_DIRS = ['ImagePicker', 'ImageManipulator', 'DocumentPicker', 'Camera', 'signatures', EVIDENCE_DIR] as const;

export const nativeFs: LocalFs = {
  roots: () => [Paths.document.uri, Paths.cache.uri],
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
  }
  return failed;
}

/**
 * Review M8: files in `<documents>/evidence` that nothing refers to any more (a cancelled capture, a removed photo, a
 * discarded draft, an upload whose local copy could not be deleted). Run at app start, before any screen can be
 * capturing. `keep` = every local URI still referenced (file rows not uploaded yet, drafts). Returns how many went.
 */
export function sweepEvidence(fs: LocalFs, keep: readonly string[]): number {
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
  const cache = roots[1];
  if (!cache || !isOwnFile(uri, [cache])) return false; // a gallery / content:// / documents file is never ours to delete
  try {
    fs.deleteFile(uri);
    return true;
  } catch {
    return false;
  }
}
