/**
 * PHASE9_CONTRACT §1 "Offline references": the phone creates the file id, a record (sync op payload) may refer to it
 * before the upload, and the bytes follow the data. This module keeps the local references and runs the upload queue:
 *
 *   PENDING_UPLOAD ─(parent record synced)→ presign → PUT → complete → UPLOADED
 *        ↑  network / 5xx: back to PENDING_UPLOAD with backoff (same file id: presign of a pending file resumes)
 *        └─ refused (QUARANTINED / REJECTED / HASH_MISMATCH / NOT_ALLOWED / TOO_LARGE / FILE_NOT_OWNED): FAILED, kept
 *        └─ 403 MODULE_NOT_ENABLED (§11.12 SEC9-L9: the parent's module is off): held in PENDING_UPLOAD, tried again later
 *   the local file is gone (cleared by the OS / user): LOCAL_MISSING, kept — the record shows "evidence missing"
 *
 * Rules: nothing is ever deleted here (the server's `filesPending` job flags records EVIDENCE_MISSING after
 * `files.pendingUploadHours`; the phone shows that flag, it never drops a reference); files go only after their
 * parent record reached the server (dependency order "files after data", §10.3); one upload run at a time.
 */
import { backoffDelayMs } from '../sync/backoff';
import { sessionChanged, sessionNumber } from '../api/refreshTurn';
import { isAlreadySaved, isResultUnknown } from '../api/types';
import type { FilePresignUploadRequest, FilePurpose, FileUploadTicket } from './contract';

export type LocalFileStatus = 'PENDING_UPLOAD' | 'UPLOADING' | 'UPLOADED' | 'FAILED' | 'LOCAL_MISSING';

/** Round 5 (8): after this many unconfirmed tries the file gets a note in the Sync centre. */
export const FILE_UNCONFIRMED_NOTE_AFTER = 5;

export type LocalFileRef = {
  id: string;
  purpose: FilePurpose;
  parentType: string | null;
  parentId: string | null;
  /**
   * Review H6: the sync record (op entity id) the upload waits for — the parent may be a child of it (an expense item
   * of a claim, an attendance day of a correction …). Null = wait on `parentId` (same record).
   */
  ownerEntityId: string | null;
  localUri: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  fileName: string | null;
  capturedAt: string | null;
  lat: number | null;
  lng: number | null;
  status: LocalFileStatus;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: number;
  /** The server's status after complete (READY / QUARANTINED / REJECTED …). */
  serverStatus: string | null;
  /**
   * Round 5 (8): tries whose result the server could not confirm (ALREADY_SAVED / RESULT_UNKNOWN without a READY copy).
   * From FILE_UNCONFIRMED_NOTE_AFTER on the Sync centre puts a note on the file. Missing / null = 0.
   */
  unconfirmedTries?: number | null;
  createdAt: number;
  updatedAt: number;
};

export interface FileRefStore {
  insert(f: LocalFileRef): Promise<void>;
  get(id: string): Promise<LocalFileRef | null>;
  update(id: string, patch: Partial<LocalFileRef>): Promise<void>;
  listAll(): Promise<LocalFileRef[]>;
  /** Crash recovery: UPLOADING left by a killed app → PENDING_UPLOAD, one attempt more (a new presign key, a fresh link). */
  resetInFlight(): Promise<number>;
  /** Simulator re-test (1): the reference of a file whose change was removed from the phone (never uploaded). */
  remove?(id: string): Promise<void>;
}

/**
 * Not-uploaded files a set of removed ops referred to (any string in their payloads equal to a file id, e.g. the
 * completion's photo ids), or that wait on a record with no unsent change left (nothing would ever carry them).
 */
export function filesOfRemovedOps(files: readonly LocalFileRef[], payloads: readonly unknown[], orphanedOwners: ReadonlySet<string>): LocalFileRef[] {
  const ids = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') ids.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  payloads.forEach(walk);
  return files.filter((f) => f.status !== 'UPLOADED' && (ids.has(f.id) || orphanedOwners.has(ownerOf(f) ?? '')));
}

export interface FileTransport {
  presign(req: FilePresignUploadRequest, idempotencyKey: string): Promise<FileUploadTicket>;
  /** PUT the local bytes to the ticket URL. Throws FileReadError when the local file cannot be read. */
  put(ticket: FileUploadTicket, file: LocalFileRef): Promise<void>;
  complete(id: string, sha256: string): Promise<{ status: string }>;
  /** GET /files/:id — the server's status of a file (review H5: a complete refused NOT_PENDING is checked here). */
  get(id: string): Promise<{ status: string }>;
}

/** The local file is not readable any more (deleted from the cache / storage). */
export class FileReadError extends Error {
  constructor(message = 'Local file not readable') {
    super(message);
    this.name = 'FileReadError';
  }
}

/** The record a file waits for before it is uploaded ("files after data"). */
/**
 * Review M8: may the local bytes of this file go? Only when the server confirmed it complete (UPLOADED + READY),
 * its owner record has nothing unsynced (queued / failed / conflict), and no draft refers to it.
 */
export function localCopyReleasable(f: Pick<LocalFileRef, 'status' | 'serverStatus' | 'ownerEntityId' | 'parentId'>, ownerUnsynced: boolean, inDraft: boolean): boolean {
  return f.status === 'UPLOADED' && f.serverStatus === 'READY' && !ownerUnsynced && !inDraft;
}

export const ownerOf = (f: Pick<LocalFileRef, 'ownerEntityId' | 'parentId'>) => f.ownerEntityId ?? f.parentId;

/** Server refusals a re-send cannot fix (the file is kept and shown; the user re-captures in Phase 10 screens). */
const PERMANENT = new Set(['VALIDATION_FAILED', 'CONFLICT', 'FORBIDDEN', 'STORAGE_LIMIT_EXCEEDED', 'NOT_FOUND']);

/** What another build of the app can put right: only the request itself (its text says so: files.reason.VALIDATION_FAILED). */
const UPDATE_CAN_SOLVE = new Set(['VALIDATION_FAILED']);

export type NewFileRef = Pick<LocalFileRef, 'id' | 'purpose' | 'localUri' | 'mime' | 'sizeBytes' | 'sha256'> &
  Partial<Pick<LocalFileRef, 'parentType' | 'parentId' | 'ownerEntityId' | 'fileName' | 'capturedAt' | 'lat' | 'lng'>>;

export function newFileRef(input: NewFileRef, now: number): LocalFileRef {
  return {
    parentType: null, parentId: null, ownerEntityId: null, fileName: null, capturedAt: null, lat: null, lng: null,
    ...input,
    status: 'PENDING_UPLOAD', attempts: 0, lastError: null, nextAttemptAt: 0, serverStatus: null, unconfirmedTries: 0, createdAt: now, updatedAt: now,
  };
}

/** The presign body of a reference (fileId = the phone's id; resumes a pending upload). */
export function presignBody(f: LocalFileRef): FilePresignUploadRequest {
  return {
    fileId: f.id, purpose: f.purpose, mime: f.mime, sizeBytes: f.sizeBytes, sha256: f.sha256,
    ...(f.fileName ? { fileName: f.fileName } : {}),
    ...(f.parentType && f.parentId ? { parent: { type: f.parentType, id: f.parentId } } : {}),
    ...(f.capturedAt ? { capturedAt: f.capturedAt } : {}),
    ...(typeof f.lat === 'number' && typeof f.lng === 'number' ? { lat: f.lat, lng: f.lng } : {}),
  };
}

export type FileUploadReport = { uploaded: number; failed: number; retrying: number; missing: number; waiting: number };

/** What the user sees for evidence (Sync centre / record detail). */
export type EvidenceState = 'uploaded' | 'pending' | 'failed' | 'missing';
export function evidenceStateOf(f: Pick<LocalFileRef, 'status'>): EvidenceState {
  switch (f.status) {
    case 'UPLOADED':
      return 'uploaded';
    case 'FAILED':
      return 'failed';
    case 'LOCAL_MISSING':
      return 'missing';
    default:
      return 'pending';
  }
}

/** i18n key saying why a file was refused (`files.reason.*`, else the general error text); never the raw code. */
export function fileReasonKey(code: string, exists: (key: string) => boolean): string {
  return [`files.reason.${code}`, `errors.${code}`].find(exists) ?? 'errors.UNKNOWN';
}

/** §11.12 SEC9-L9: the server refuses files of a record whose module the organization switched off. Not an error of the user. */
export const FILE_MODULE_OFF = 'MODULE_NOT_ENABLED';
export function isHeldFile(f: Pick<LocalFileRef, 'status' | 'lastError'>): boolean {
  return f.status === 'PENDING_UPLOAD' && f.lastError === FILE_MODULE_OFF;
}

/** `held` is the part of `pending` waiting for a module to be switched back on. */
export type FileCounts = { pending: number; failed: number; missing: number; held: number };
export function fileCounts(files: readonly Pick<LocalFileRef, 'status' | 'lastError'>[]): FileCounts {
  const c: FileCounts = { pending: 0, failed: 0, missing: 0, held: 0 };
  for (const f of files) {
    const s = evidenceStateOf(f);
    if (isHeldFile(f)) c.held++;
    if (s === 'pending') c.pending++;
    else if (s === 'failed') c.failed++;
    else if (s === 'missing') c.missing++;
  }
  return c;
}

export class FileUploadQueue {
  private running: Promise<FileUploadReport> | null = null;
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      store: FileRefStore;
      transport: FileTransport;
      /** Has the parent record reached the server (no unsynced op on it)? No parent → true. */
      parentSynced: (parentId: string) => Promise<boolean>;
      uuid: () => string;
      now?: () => number;
      jitter?: () => number;
      /** P11-C82: whose files these are, asked when a run begins: the server refuses them under anybody else's token. */
      person?: () => string | null;
      /** Review M8: the bytes are on the server — the local copy can go (never throws into the queue). */
      onUploaded?: (f: LocalFileRef) => void | Promise<void>;
    },
  ) {
    this.now = deps.now ?? Date.now;
  }

  /** Record a reference (call in the same flow that writes the referencing record / op). */
  async add(input: NewFileRef): Promise<LocalFileRef> {
    const f = newFileRef(input, this.now());
    await this.deps.store.insert(f);
    return f;
  }

  /** Single flight: concurrent callers share the run. */
  run(opts: { force?: boolean } = {}): Promise<FileUploadReport> {
    this.running ??= this.runOnce(opts.force ?? false).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** The user taps Retry on a failed / missing file (e.g. after fixing storage): it goes back to the queue. */
  async retry(id: string): Promise<void> {
    const f = await this.deps.store.get(id);
    if (!f || f.status === 'UPLOADED' || f.status === 'UPLOADING') return;
    await this.deps.store.update(id, { status: 'PENDING_UPLOAD', nextAttemptAt: 0, lastError: null, updatedAt: this.now() });
  }

  /** A new build runs for the first time: files whose request the server did not accept go once more. How many. */
  async retryAfterUpdate(): Promise<number> {
    const again = (await this.deps.store.listAll()).filter((f) => f.status === 'FAILED' && UPDATE_CAN_SOLVE.has(f.lastError ?? ''));
    for (const f of again) await this.retry(f.id);
    return again.length;
  }

  private async runOnce(force: boolean): Promise<FileUploadReport> {
    const report: FileUploadReport = { uploaded: 0, failed: 0, retrying: 0, missing: 0, waiting: 0 };
    const t = this.now();
    const mine = sessionNumber();
    const person = this.deps.person?.() ?? null;
    const all = (await this.deps.store.listAll()).filter((f) => f.status === 'PENDING_UPLOAD').sort((a, b) => a.createdAt - b.createdAt);
    for (const f of all) {
      if (!force && f.nextAttemptAt > t) continue;
      const owner = ownerOf(f);
      if (owner && !(await this.deps.parentSynced(owner))) {
        report.waiting++;
        continue;
      }
      await this.deps.store.update(f.id, { status: 'UPLOADING', updatedAt: this.now() });
      // Signed out meanwhile: this person's files never go up under the next one; they wait as they were.
      if (mine !== sessionNumber()) {
        await this.deps.store.update(f.id, { status: 'PENDING_UPLOAD', updatedAt: this.now() });
        return report;
      }
      try {
        const ticket = await this.deps.transport.presign({ ...presignBody(f), ...(person ? { forUserId: person } : {}) }, `file-${f.id}-${f.attempts}`);
        // Review H5: the same id is already READY with this hash (the app died after complete): nothing to send.
        const done = ticket.status === 'READY' ? { status: 'READY' } : await this.putAndComplete(ticket, f, mine);
        if (done.status === 'READY' || done.status === 'PENDING_UPLOAD') {
          // PENDING_UPLOAD after complete = the scan is still running; the bytes are on the server either way.
          await this.deps.store.update(f.id, { status: 'UPLOADED', serverStatus: done.status, attempts: f.attempts + 1, lastError: null, updatedAt: this.now() });
          report.uploaded++;
          try {
            // Only once the server confirms the file complete (READY); a scan still running keeps the local copy.
            if (done.status === 'READY') await this.deps.onUploaded?.({ ...f, status: 'UPLOADED', serverStatus: done.status });
          } catch {
            // a copy left behind is removed by the next sweep
          }
        } else {
          await this.deps.store.update(f.id, { status: 'FAILED', serverStatus: done.status, attempts: f.attempts + 1, lastError: done.status, updatedAt: this.now() });
          report.failed++;
        }
      } catch (e) {
        // Signed out meanwhile (the bytes can take minutes): whatever went wrong says nothing about the file. It waits
        // and goes again in its own person's next session; what the server has by then is recognized there. Counted as
        // an attempt, because the presign key was used: under the same key the server gives its stored answer again for
        // a day, with a link that is over after minutes. `attempts` has no limit, so interruptions never end a file.
        if (mine !== sessionNumber()) {
          await this.deps.store.update(f.id, { status: 'PENDING_UPLOAD', attempts: f.attempts + 1, updatedAt: this.now() });
          return report;
        }
        if (e instanceof FileReadError) {
          await this.deps.store.update(f.id, { status: 'LOCAL_MISSING', attempts: f.attempts + 1, lastError: 'LOCAL_MISSING', updatedAt: this.now() });
          report.missing++;
          continue;
        }
        const code = (e as { code?: string }).code ?? 'NETWORK_ERROR';
        const retryable = (e as { retryable?: boolean }).retryable;
        // P11-C82: somebody else is signed in at the server. Nothing was stored and the key is unused: the files wait as
        // they were for their own person.
        if (code === 'PERSON_MISMATCH') {
          await this.deps.store.update(f.id, { status: 'PENDING_UPLOAD', updatedAt: this.now() });
          report.waiting++;
          break;
        }
        // backend b2e4d64 / 58f69c9: saved by an earlier attempt, or not known whether it was saved — never FAILED.
        // The server's copy of the file decides: only READY means stored. PENDING_UPLOAD there is "no confirmed file
        // yet" (the row exists from the presign on; the scan runs inside complete, and a rolled-back complete has also
        // lost the staging object) → it waits and goes again from the start: a new presign key, PUT, complete.
        if (isAlreadySaved(e) || isResultUnknown(e)) {
          const meta = await this.deps.transport.get(f.id).catch(() => null);
          if (meta?.status === 'READY') {
            await this.deps.store.update(f.id, { status: 'UPLOADED', serverStatus: meta.status, attempts: f.attempts + 1, lastError: null, updatedAt: this.now() });
            report.uploaded++;
            if (meta.status === 'READY') await Promise.resolve(this.deps.onUploaded?.({ ...f, status: 'UPLOADED', serverStatus: meta.status })).catch(() => undefined);
            continue;
          }
          const attempts = f.attempts + 1;
          await this.deps.store.update(f.id, {
            status: 'PENDING_UPLOAD', attempts, lastError: code, unconfirmedTries: (f.unconfirmedTries ?? 0) + 1,
            nextAttemptAt: this.now() + backoffDelayMs(attempts, { jitter: this.deps.jitter }), updatedAt: this.now(),
          });
          report.retrying++;
          continue;
        }
        // Review H6: the parent is not visible because its record has not reached the server yet → waiting, not FAILED.
        if (code === 'NOT_FOUND' && owner && !(await this.deps.parentSynced(owner))) {
          await this.deps.store.update(f.id, { status: 'PENDING_UPLOAD', lastError: null, updatedAt: this.now() });
          report.waiting++;
          continue;
        }
        // §11.12 SEC9-L9: the module of the parent record is off → held (kept, never FAILED); tried again with backoff,
        // so it goes once the organization switches the module back on. Counted as waiting, not as an error.
        if (code === FILE_MODULE_OFF) {
          const attempts = f.attempts + 1;
          await this.deps.store.update(f.id, {
            status: 'PENDING_UPLOAD', attempts, lastError: code,
            nextAttemptAt: this.now() + backoffDelayMs(attempts, { jitter: this.deps.jitter }), updatedAt: this.now(),
          });
          report.waiting++;
          continue;
        }
        if (PERMANENT.has(code) && retryable !== true) {
          await this.deps.store.update(f.id, { status: 'FAILED', attempts: f.attempts + 1, lastError: code, updatedAt: this.now() });
          report.failed++;
        } else {
          const attempts = f.attempts + 1;
          await this.deps.store.update(f.id, {
            status: 'PENDING_UPLOAD', attempts, lastError: code,
            nextAttemptAt: this.now() + backoffDelayMs(attempts, { jitter: this.deps.jitter }), updatedAt: this.now(),
          });
          report.retrying++;
          // Offline: the rest would fail the same way.
          if (code === 'NETWORK_ERROR' || code === 'TIMEOUT') break;
        }
      }
    }
    return report;
  }

  /** PUT + complete; a complete refused CONFLICT NOT_PENDING means an earlier run finished it: the server's status counts. */
  private async putAndComplete(ticket: FileUploadTicket, f: LocalFileRef, mine: number): Promise<{ status: string }> {
    // asked for again before each call: the server knows whose it is only by the token of whoever is signed in
    const stillMine = () => {
      if (mine !== sessionNumber()) throw sessionChanged();
    };
    stillMine();
    await this.deps.transport.put(ticket, f);
    stillMine();
    try {
      return await this.deps.transport.complete(f.id, f.sha256);
    } catch (e) {
      stillMine();
      const err = e as { code?: string; details?: { reason?: unknown } };
      if (err.code === 'CONFLICT' && err.details?.reason === 'NOT_PENDING') {
        const meta = await this.deps.transport.get(f.id);
        if (meta.status === 'READY') return meta;
      }
      throw e;
    }
  }
}

export class MemoryFileRefStore implements FileRefStore {
  private rows = new Map<string, LocalFileRef>();
  async insert(f: LocalFileRef) {
    if (this.rows.has(f.id)) throw new Error('duplicate file id');
    this.rows.set(f.id, { ...f });
  }
  async get(id: string) {
    const r = this.rows.get(id);
    return r ? { ...r } : null;
  }
  async update(id: string, patch: Partial<LocalFileRef>) {
    const r = this.rows.get(id);
    if (r) this.rows.set(id, { ...r, ...patch });
  }
  async listAll() {
    return [...this.rows.values()].map((r) => ({ ...r }));
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
  async resetInFlight() {
    let n = 0;
    for (const r of this.rows.values()) if (r.status === 'UPLOADING') { r.status = 'PENDING_UPLOAD'; r.attempts += 1; n++; }
    return n;
  }
}
