/**
 * The fingerprint of a request (ADR 0089): what tells "the same request"
 * from another, for an Idempotency-Key and for a step-up token.
 *
 * It is keyed. A request can carry a secret, such as a new password, and a
 * plain hash of it, kept in a table, could be guessed against at billions of
 * tries a second by anyone with a copy. Under a key the server holds, a copy
 * of the table alone tells nothing.
 *
 * NOT IMPLEMENTED YET: createRequestFingerprint throws. The tests in
 * request-fingerprint.spec.ts and idempotency-fingerprint.spec.ts are its
 * contract, written first because idempotency is a money path (plan row
 * 1.4). Changes here need Henson's line-by-line review.
 */

/** "PUT /me/password" and its params, query and body, to a fingerprint in hex. */
export type RequestFingerprint = (
  operation: string,
  request: unknown,
) => string;

/** The fewest bytes the key may have. */
export const FINGERPRINT_KEY_MIN_BYTES = 32;

/**
 * The fingerprint under this key: HMAC-SHA-256 over the operation and the
 * request in canonical JSON (object keys sorted). Every copy of a service
 * needs the same key, and so do core and every service that runs a step-up
 * action, because core takes the fingerprint and the service checks it.
 */
export const createRequestFingerprint = (
  _key: Uint8Array,
): RequestFingerprint => {
  throw new Error(
    'platform/idempotency request fingerprints are not implemented yet (ADR 0089).',
  );
};
