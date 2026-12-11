import type { SecretBox } from '@hk/core/identity/application';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM for the authenticators' secrets (ADR 0087). The keys live in
 * the IDENTITY_TOTP_KEY setting, never in the database, so a copy of the
 * database alone cannot make codes.
 *
 * The setting lists keys as `id:base64`, separated by commas; the first
 * seals, every one opens. To change key: put the new one first, keep the
 * old one after it until every secret has been sealed again or removed.
 *
 * A sealed value is base64url of: a 12-byte random nonce, the 16-byte tag,
 * then the ciphertext. The key's id is bound in as associated data, so a
 * value cannot be passed off under another key's id.
 */
export interface SecretBoxKey {
  id: string;
  key: Uint8Array;
}

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Reads the setting. Throws, naming no key material, when it is wrong. */
export const parseSecretBoxKeys = (setting: string): SecretBoxKey[] => {
  const keys = setting
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const colon = entry.indexOf(':');
      const id = colon > 0 ? entry.slice(0, colon) : '';
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
        throw new Error(
          'Each key must be written id:base64, with an id of letters, digits, - or _.',
        );
      }
      const key = Buffer.from(entry.slice(colon + 1), 'base64');
      if (key.length !== 32) {
        throw new Error(`Key ${id} must be 32 bytes, in base64.`);
      }
      return { id, key: new Uint8Array(key) };
    });
  if (keys.length === 0) throw new Error('At least one key is needed.');
  if (new Set(keys.map((k) => k.id)).size !== keys.length) {
    throw new Error('Two keys have the same id.');
  }
  return keys;
};

export const createSecretBox = (keys: readonly SecretBoxKey[]): SecretBox => {
  const [current] = keys;
  if (!current) throw new Error('At least one key is needed.');
  const byId = new Map(keys.map((k) => [k.id, k.key]));

  return {
    seal: (plaintext) => {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', current.key, nonce);
      cipher.setAAD(Buffer.from(current.id, 'utf8'));
      const body = Buffer.concat([
        cipher.update(plaintext, 'utf8'),
        cipher.final(),
      ]);
      return {
        ciphertext: Buffer.concat([nonce, cipher.getAuthTag(), body]).toString(
          'base64url',
        ),
        keyId: current.id,
      };
    },

    open: (sealed) => {
      const key = byId.get(sealed.keyId);
      if (!key) throw new Error('The key this secret was sealed with is gone.');
      const raw = Buffer.from(sealed.ciphertext, 'base64url');
      if (raw.length <= NONCE_BYTES + TAG_BYTES) {
        throw new Error('This sealed secret is cut short.');
      }
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        raw.subarray(0, NONCE_BYTES),
      );
      decipher.setAAD(Buffer.from(sealed.keyId, 'utf8'));
      decipher.setAuthTag(raw.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
      return Buffer.concat([
        decipher.update(raw.subarray(NONCE_BYTES + TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    },
  };
};
