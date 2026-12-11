import { createHmac } from 'node:crypto';

/**
 * The fingerprint of a request (ADR 0089): what tells "the same request"
 * from another, for an Idempotency-Key and for a step-up token.
 *
 * It is keyed. A request can carry a secret, such as a new password, and a
 * plain hash of it, kept in a table, could be guessed against at billions of
 * tries a second by anyone with a copy. Under a key the server holds, a copy
 * of the table alone tells nothing.
 *
 * The tests in request-fingerprint.spec.ts and idempotency-fingerprint.spec.ts
 * are its contract, written first because idempotency is a money path (plan
 * row 1.4). Changes here need Henson's line-by-line review.
 */

/** "PUT /me/password" and its params, query and body, to a fingerprint in hex. */
export type RequestFingerprint = (
  operation: string,
  request: unknown,
) => string;

/** The fewest bytes the key may have. */
export const FINGERPRINT_KEY_MIN_BYTES = 32;

/** A value as it is after a round trip through JSON, which is how it is stored and replayed. */
const asJson = (value: unknown): unknown =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);

/** JSON text that is the same for equal values, whatever the order of object keys. */
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

/**
 * The fingerprint under this key: HMAC-SHA-256 over the operation and the
 * request in canonical JSON (object keys sorted). Every copy of a service
 * needs the same key, and so do core and every service that runs a step-up
 * action, because core takes the fingerprint and the service checks it.
 */
export const createRequestFingerprint = (
  key: Uint8Array,
): RequestFingerprint => {
  if (key.length < FINGERPRINT_KEY_MIN_BYTES) {
    // Says the length it needs, never the key.
    throw new Error(
      `A request fingerprint key needs at least ${FINGERPRINT_KEY_MIN_BYTES} bytes.`,
    );
  }
  // Its own copy: a caller that reuses its array changes nothing here.
  const own = Buffer.from(key);
  return (operation, request) =>
    createHmac('sha256', own)
      .update(canonicalJson({ operation, request: asJson(request) }))
      .digest('hex');
};
