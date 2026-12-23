/**
 * PHASE10 §2.3 / N.9 — one capture pipeline for every evidence file (selfie, visit photo / signature / document,
 * task evidence, expense receipt, customer photo, form files, leave document, correction evidence):
 *
 *   adapter (camera | library | document picker | signature pad)
 *     → image? resize + re-encode JPEG (EXIF dropped, D-5): selfie 1024 px, other photos 1600 px, quality 0.7
 *     → mime + size checked against the purpose table the server enforces (cached `GET /files/purposes`)
 *     → copied into `<documents>/evidence/<id>.<ext>` (wiped on logout / revoke) → SHA-256
 *     → NewFileRef (id made on the phone; capture time + GPS as fields, never EXIF)
 *
 * The record names the file id at once; the upload follows the data (existing FileUploadQueue). Nothing here talks
 * to the network. Every native step goes through `native()` so Jest and the simulator run on the mocks.
 */
import { toStoredUri } from '../fieldwork/fileUri';
import type { FilePurpose } from '../fieldwork/contract';
import type { NewFileRef } from '../fieldwork/files';
import type { MediaAsset, NativeAdapters } from '../native/types';

export type CaptureSource = 'camera' | 'library' | 'document' | 'signature';
export type CaptureRequest = {
  purpose: FilePurpose;
  source: CaptureSource;
  /** Selfie: front camera, no library pick (anti-spoof). */
  facing?: 'front' | 'back';
  /** The drawing pad's view (signature, real adapter). */
  signatureTarget?: unknown;
  /** Document picker filters. */
  documentTypes?: readonly string[];
  parentType?: string | null;
  parentId?: string | null;
  ownerEntityId?: string | null;
  position?: { lat: number; lng: number } | null;
};

/** One row of `GET /files/purposes` (PHASE9 §11.1 FilePurposeView) — only what the phone checks. */
export type PurposeRule = { key: string; allowedMime: string[]; maxBytes: number };

/** Long edge / quality of a photo of a purpose (§2.3). Not business rules: device image processing settings. */
export const IMAGE_PROFILE = { selfie: { maxEdge: 1024, quality: 0.7 }, photo: { maxEdge: 1600, quality: 0.7 } } as const;

export class CaptureRefused extends Error {
  constructor(public readonly reason: 'MIME_NOT_ALLOWED' | 'TOO_LARGE' | 'SELFIE_CAMERA_ONLY' | 'STORAGE', public readonly detail?: Record<string, unknown>) {
    super(reason);
    this.name = 'CaptureRefused';
  }
}

export function extOf(mime: string, name?: string | null): string {
  const m = mime.toLowerCase();
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
  if (m === 'image/png') return 'png';
  if (m === 'image/webp') return 'webp';
  if (m === 'image/heic') return 'heic';
  if (m === 'application/pdf') return 'pdf';
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(name ?? '')?.[1];
  return fromName ? fromName.toLowerCase() : 'bin';
}

/** `image/*` style patterns of the purpose table. */
export function mimeAllowed(mime: string, allowed: readonly string[]): boolean {
  if (!allowed.length) return true;
  const m = mime.toLowerCase();
  return allowed.some((a) => {
    const p = a.toLowerCase();
    return p === m || (p.endsWith('/*') && m.startsWith(p.slice(0, -1)));
  });
}

/** Refused before queueing when the cached purpose table says the server would refuse it (null table = server checks). */
export function checkAgainstPurpose(purpose: FilePurpose, mime: string, sizeBytes: number, rules: readonly PurposeRule[] | null): void {
  const rule = rules?.find((r) => r.key === purpose);
  if (!rule) return;
  if (!mimeAllowed(mime, rule.allowedMime)) throw new CaptureRefused('MIME_NOT_ALLOWED', { allowed: rule.allowedMime });
  if (rule.maxBytes > 0 && sizeBytes > rule.maxBytes) throw new CaptureRefused('TOO_LARGE', { maxBytes: rule.maxBytes, sizeBytes });
}

async function acquire(req: CaptureRequest, n: NativeAdapters): Promise<MediaAsset | null> {
  if (req.purpose === 'ATTENDANCE_SELFIE' && req.source !== 'camera') throw new CaptureRefused('SELFIE_CAMERA_ONLY');
  switch (req.source) {
    case 'camera':
    case 'library':
      return n.camera.capture({ source: req.source, facing: req.facing ?? (req.purpose === 'ATTENDANCE_SELFIE' ? 'front' : 'back') });
    case 'document':
      return n.documents.pick(req.documentTypes);
    case 'signature':
      return n.signature.capture(req.signatureTarget);
  }
}

/**
 * Capture → process → check → store → hash. null = the person cancelled. Throws DevicePermissionError (permission
 * missing — the UI shows the permission sheet) or CaptureRefused.
 */
export async function captureMedia(
  req: CaptureRequest,
  deps: { native: NativeAdapters; uuid: () => string; now?: () => Date; purposes?: readonly PurposeRule[] | null },
): Promise<NewFileRef | null> {
  const n = deps.native;
  const raw = await acquire(req, n);
  if (!raw) return null;
  // Photos are re-encoded (EXIF dropped, size bounded); a signature PNG and documents are kept as they are.
  const isPhoto = raw.mime.toLowerCase().startsWith('image/') && req.source !== 'signature';
  const profile = req.purpose === 'ATTENDANCE_SELFIE' ? IMAGE_PROFILE.selfie : IMAGE_PROFILE.photo;
  const asset = isPhoto ? await n.images.process(raw, profile) : raw;
  checkAgainstPurpose(req.purpose, asset.mime, asset.sizeBytes ?? 0, deps.purposes ?? null);
  const id = deps.uuid();
  let stored: { uri: string; sizeBytes: number };
  try {
    stored = await n.files.persist(asset, id, extOf(asset.mime, asset.name));
  } catch (e) {
    throw new CaptureRefused('STORAGE', { message: e instanceof Error ? e.message : String(e) });
  }
  // Review M8: the picker / camera original (it may still carry EXIF GPS) is not kept once re-encoded.
  if (raw.uri !== asset.uri) n.files.discardTemp?.(raw.uri);
  checkAgainstPurpose(req.purpose, asset.mime, stored.sizeBytes, deps.purposes ?? null);
  const sha256 = await n.files.sha256(stored.uri);
  return {
    id,
    purpose: req.purpose,
    // Review H8: own files are kept as bp-doc:// (resolved against the documents folder of the day).
    localUri: toStoredUri(stored.uri),
    mime: asset.mime,
    sizeBytes: stored.sizeBytes,
    sha256,
    fileName: asset.name ?? null,
    capturedAt: (deps.now?.() ?? new Date()).toISOString(),
    ...(req.position ? { lat: req.position.lat, lng: req.position.lng } : {}),
    ...(req.parentType ? { parentType: req.parentType } : {}),
    ...(req.parentId ? { parentId: req.parentId } : {}),
    ...(req.ownerEntityId ? { ownerEntityId: req.ownerEntityId } : {}),
  };
}
