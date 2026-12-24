/**
 * Review H8 — evidence file references survive an app update. iOS may move the app container on update, so an
 * absolute `file:///…/Documents/evidence/x.jpg` stored in the database or a draft can point nowhere afterwards. The
 * phone therefore stores own evidence files as `bp-doc://evidence/<name>` and resolves that against the CURRENT
 * documents folder whenever it reads, shows, uploads or deletes the file.
 * Other URIs (mock://, content://, a picker's temporary file) are kept as they are.
 */
import { Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { EVIDENCE_DIR } from './localFiles';

export const OWN_SCHEME = 'bp-doc://';
const LEGACY_EVIDENCE = new RegExp(`^file://.*/${EVIDENCE_DIR}/([^/]+)$`);

let rootOf: () => string = () => {
  try {
    return Paths.document.uri;
  } catch {
    return '';
  }
};
/** Tests: a different documents folder (simulates the container moving on update). */
export function setDocumentRootForTests(fn: (() => string) | null) {
  rootOf = fn ?? (() => Paths.document.uri);
}
const root = () => {
  const r = rootOf();
  return r.endsWith('/') ? r : `${r}/`;
};

/** The form kept in the database / drafts. Own evidence files (any container path, old or current) → `bp-doc://`. */
export function toStoredUri(uri: string): string {
  if (!uri || uri.startsWith(OWN_SCHEME)) return uri;
  const r = root();
  if (r !== '/' && uri.startsWith(r)) return OWN_SCHEME + uri.slice(r.length);
  const legacy = LEGACY_EVIDENCE.exec(uri);
  if (legacy && !uri.includes('/../')) return `${OWN_SCHEME}${EVIDENCE_DIR}/${legacy[1]}`;
  return uri;
}

/** The URI to read / show / delete now. */
export function resolveUri(uri: string): string {
  return uri.startsWith(OWN_SCHEME) ? root() + uri.slice(OWN_SCHEME.length) : uri;
}

/** Did `toStoredUri` change it (an old absolute reference that needs rewriting)? */
export function needsMigration(uri: unknown): uri is string {
  return typeof uri === 'string' && !uri.startsWith(OWN_SCHEME) && toStoredUri(uri) !== uri;
}

/**
 * Review H8: references stored by builds before this one are absolute (`file:///…/Documents/evidence/x.jpg`) and may
 * point into an old app container after an iOS update. Rewrite them to `bp-doc://evidence/x.jpg` — in the files
 * table and in saved form drafts — once, at start. Idempotent; never deletes a reference.
 */
export async function migrateStoredFileUris(db: Pick<SQLiteDatabase, 'withTransactionAsync' | 'getAllAsync' | 'runAsync'>, draftEntity: string): Promise<number> {
  let n = 0;
  await db.withTransactionAsync(async () => {
    const rows = await db.getAllAsync<{ id: string; local_uri: string }>("SELECT id, local_uri FROM files WHERE local_uri LIKE 'file://%'");
    for (const r of rows) {
      if (!needsMigration(r.local_uri)) continue;
      await db.runAsync('UPDATE files SET local_uri = ? WHERE id = ?', [toStoredUri(r.local_uri), r.id]);
      n++;
    }
    const drafts = await db.getAllAsync<{ id: string; record: string }>('SELECT id, record FROM field_records WHERE entity = ?', [draftEntity]);
    for (const d of drafts) {
      type DraftRec = { files?: { localUri?: unknown }[] } & Record<string, unknown>;
      let rec: DraftRec;
      try {
        rec = JSON.parse(d.record) as DraftRec;
      } catch {
        continue;
      }
      const files = Array.isArray(rec?.files) ? rec.files : [];
      if (!files.some((f) => needsMigration(f?.localUri))) continue;
      const next = { ...rec, files: files.map((f) => (needsMigration(f?.localUri) ? { ...f, localUri: toStoredUri(f.localUri) } : f)) };
      await db.runAsync('UPDATE field_records SET record = ? WHERE entity = ? AND id = ?', [JSON.stringify(next), draftEntity, d.id]);
      n++;
    }
  });
  return n;
}


/**
 * Sim run 2 M5: files an earlier build marked "no longer on this phone" (LOCAL_MISSING) because it read them through an
 * old container path. When the file IS in the evidence folder now (`present`: its file names), it goes back to the
 * upload queue (fresh attempts). Returns how many were released.
 */
export async function releaseFoundFiles(db: Pick<SQLiteDatabase, 'getAllAsync' | 'runAsync'>, present: ReadonlySet<string>, now: number): Promise<number> {
  if (!present.size) return 0;
  const rows = await db.getAllAsync<{ id: string; local_uri: string }>("SELECT id, local_uri FROM files WHERE status = 'LOCAL_MISSING'");
  let n = 0;
  for (const r of rows) {
    const stored = toStoredUri(r.local_uri);
    const name = stored.startsWith(`${OWN_SCHEME}${EVIDENCE_DIR}/`) ? stored.slice(`${OWN_SCHEME}${EVIDENCE_DIR}/`.length) : null;
    if (!name || !present.has(name)) continue;
    await db.runAsync("UPDATE files SET status = 'PENDING_UPLOAD', local_uri = ?, attempts = 0, last_error = NULL, next_attempt_at = 0, updated_at = ? WHERE id = ?", [stored, now, r.id]);
    n++;
  }
  return n;
}
