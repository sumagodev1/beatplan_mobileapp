/**
 * Simulator run H2 — the file PUT of a presigned upload ticket.
 *
 * 1. The local-disk driver hands out a RELATIVE link (`/api/v1/files/blob/<token>`, FILES_PUBLIC_BASE_URL): it is
 *    resolved against the API base URL's origin. Resolved as-is, the request went to the app's own dev server (Metro),
 *    which answered 200 with its manifest — and the phone took the file as uploaded.
 * 2. A 2xx alone is not proof the bytes reached storage. Accepted answers, as documented: the local blob route (200 /
 *    201 / 204, empty body or a JSON body) and S3 / object stores (2xx with an ETag). An HTML page, an Expo / Metro
 *    manifest, or any other non-empty non-JSON body is a retryable failure (the queue tries again with backoff).
 */
import { ApiError } from '../api/types';

export function resolveUploadUrl(url: string, apiBaseUrl: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;
  const origin = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)/i.exec(apiBaseUrl)?.[1] ?? '';
  if (url.startsWith('/')) return `${origin}${url}`;
  return `${apiBaseUrl.replace(/\/+$/, '')}/${url}`;
}

/** What the phone needs of a fetch Response (testable without a network stack). */
export type PutResponse = { status: number; ok: boolean; headers: { get(name: string): string | null }; text(): Promise<string> };

const MANIFEST_KEYS = ['launchAsset', 'runtimeVersion', 'sdkVersion', 'bundleUrl', 'extra', 'expoClient', 'expoGo'];

/** Throws unless the response proves the bytes were stored. */
export async function verifyPutResponse(res: PutResponse): Promise<void> {
  if (!res.ok) {
    throw new ApiError(res.status >= 500 || res.status === 408 || res.status === 429 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED', `Upload failed (${res.status})`, res.status >= 500 || res.status === 408 || res.status === 429);
  }
  if (res.headers.get('etag')) return; // object store: the ETag is the stored object's
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  const body = (await res.text().catch(() => '')).trim();
  const notStored = () => new ApiError('INTERNAL_ERROR', 'Upload not stored (unexpected answer)', true, { reason: 'UPLOAD_NOT_STORED', status: res.status, contentType: type || null });
  if (type.includes('text/html') || /^<(!doctype|html|\?xml)/i.test(body)) throw notStored();
  if (!body) return; // local blob route: 200 with an empty body
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw notStored();
  }
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const o = json as Record<string, unknown>;
    if (MANIFEST_KEYS.some((k) => k in o)) throw notStored();
    if (o.success === false) throw notStored();
    return;
  }
  throw notStored();
}
