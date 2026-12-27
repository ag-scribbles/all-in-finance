// The two fingerprints the app uses, in the form Node gives them.
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export function createHash(kind: 'sha1' | 'sha256') {
  const hash = (kind === 'sha1' ? sha1 : sha256).create();
  const it = { update(data: string | Uint8Array) { hash.update(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)); return it; }, digest: (_: 'hex') => bytesToHex(hash.digest()) };
  return it;
}
