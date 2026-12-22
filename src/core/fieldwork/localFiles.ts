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
};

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
    attempt(() => fs.deleteDirectory('cache', EVIDENCE_DIR));
  }
  return failed;
}
