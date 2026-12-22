/**
 * PHASE10 N.9: evidence bytes in the app's own storage (`<documents>/evidence`, wiped on logout — localFiles.ts) and
 * their SHA-256 (expo-crypto over the stored bytes).
 */
import { Directory, File, Paths } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { EVIDENCE_DIR } from '../../fieldwork/localFiles';
import type { FileStoreAdapter, MediaAsset } from '../types';

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export const expoFiles: FileStoreAdapter = {
  async persist(asset: MediaAsset, id: string, ext: string) {
    const dir = new Directory(Paths.document, EVIDENCE_DIR);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const target = new File(dir, `${id}.${ext}`);
    if (target.exists) target.delete();
    new File(asset.uri).copySync(target);
    return { uri: target.uri, sizeBytes: target.size ?? asset.sizeBytes ?? 0 };
  },
  async sha256(uri: string) {
    const bytes = await new File(uri).bytes();
    return hex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes));
  },
};
