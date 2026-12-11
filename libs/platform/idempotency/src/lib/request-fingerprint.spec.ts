import { createHash, createHmac } from 'node:crypto';
import {
  FINGERPRINT_KEY_MIN_BYTES,
  createRequestFingerprint,
} from './request-fingerprint';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 1.4, ADR 0089).
 *
 * Written and reviewed before the implementation, and merged while it did
 * not exist (each marked it.failing). They are the contract. If one looks
 * wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * The fingerprint is kept in the idempotency and step-up tables, and goes in
 * a step-up token. A request can carry a secret, such as a new password: a
 * plain SHA-256 of it could be guessed against by anyone with a copy.
 */

/** Keys made up for the tests: no secret, only their length matters. */
const KEY = new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(7);
const OTHER_KEY = new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(9);

const OPERATION = 'PUT /me/password';
const REQUEST = {
  params: {},
  query: {},
  body: { newPassword: 'made-up-new-password-1' }, // gitleaks:allow (made up for the tests)
};

/** The operation and the request in canonical JSON, as ADR 0005 has them. */
const CANONICAL =
  '{"operation":"PUT /me/password","request":{"body":{"newPassword":"made-up-new-password-1"},"params":{},"query":{}}}';

describe('the fingerprint of a request (ADR 0089)', () => {
  it.failing(
    'is HMAC-SHA-256 under the key, over the operation and the request in canonical JSON',
    () => {
      const fingerprint = createRequestFingerprint(KEY);
      expect(fingerprint(OPERATION, REQUEST)).toBe(
        createHmac('sha256', KEY).update(CANONICAL).digest('hex'),
      );
    },
  );

  it.failing(
    'is not the plain SHA-256 that a copy of a table could be guessed against',
    () => {
      const fingerprint = createRequestFingerprint(KEY);
      expect(fingerprint(OPERATION, REQUEST)).not.toBe(
        createHash('sha256').update(CANONICAL).digest('hex'),
      );
    },
  );

  it.failing('is another under another key', () => {
    expect(createRequestFingerprint(KEY)(OPERATION, REQUEST)).not.toBe(
      createRequestFingerprint(OTHER_KEY)(OPERATION, REQUEST),
    );
  });

  it.failing('is the same whatever the order of object keys', () => {
    const fingerprint = createRequestFingerprint(KEY);
    expect(
      fingerprint(OPERATION, {
        query: {},
        body: { newPassword: 'made-up-new-password-1' },
        params: {},
      }),
    ).toBe(fingerprint(OPERATION, REQUEST));
  });

  it.failing('tells another operation and another request apart', () => {
    const fingerprint = createRequestFingerprint(KEY);
    const first = fingerprint(OPERATION, REQUEST);
    expect(fingerprint('POST /me/password', REQUEST)).not.toBe(first);
    expect(
      fingerprint(OPERATION, {
        ...REQUEST,
        body: { newPassword: 'made-up-new-password-2' },
      }),
    ).not.toBe(first);
  });

  it.failing(
    'treats a missing request as null, as it is after a round trip through JSON',
    () => {
      const fingerprint = createRequestFingerprint(KEY);
      expect(fingerprint(OPERATION, undefined)).toBe(
        fingerprint(OPERATION, null),
      );
    },
  );

  it.failing(
    `refuses a key shorter than ${FINGERPRINT_KEY_MIN_BYTES} bytes, without saying the key`,
    () => {
      const short = new Uint8Array(FINGERPRINT_KEY_MIN_BYTES - 1).fill(5);
      let message = '';
      try {
        createRequestFingerprint(short);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`${FINGERPRINT_KEY_MIN_BYTES} bytes`);
      expect(message).not.toContain(Buffer.from(short).toString('base64'));
      expect(message).not.toContain(Buffer.from(short).toString('hex'));
    },
  );

  it.failing(
    'keeps its own copy of the key: changing the array later changes nothing',
    () => {
      const key = new Uint8Array(KEY);
      const fingerprint = createRequestFingerprint(key);
      const before = fingerprint(OPERATION, REQUEST);
      key.fill(1);
      expect(fingerprint(OPERATION, REQUEST)).toBe(before);
    },
  );
});
