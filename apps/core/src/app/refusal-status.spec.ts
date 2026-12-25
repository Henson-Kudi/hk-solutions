import { STAFF_WAIT_REFUSALS, WAIT_REFUSALS } from '@hk/contracts/core-api';
import { STAFF_ERRORS } from '@hk/core/staff/domain';
import { AppError } from '@hk/platform/errors';
import { DomainError } from '@hk/platform/universal';
import { STATUS_OF_REFUSAL, withStatusOfRefusal } from './refusal-status';

/**
 * The table and the function. That the interceptor is installed and
 * answers 401 and 402 over HTTP is in gateway.integration.spec.ts.
 */
describe('the status of a refusal over HTTP', () => {
  it('is 401 for a session that is not live, a wrong password and a staff token that is not live, 402 for a product the business lacks, 429 for "wait", 503 and 502 for a PDF not made, 503 without files, 413 and 415 for an upload refused', () => {
    // Written out, so that a change to this table is a change to this test.
    expect(STATUS_OF_REFUSAL).toEqual({
      IDENTITY_SESSION_INVALID: 401,
      IDENTITY_CREDENTIALS_INVALID: 401,
      // ADR 0121: a staff session or invitation link that is not live.
      STAFF_TOKEN_INVALID: 401,
      // ADR 0122: a wrong staff email or password; too many of them.
      STAFF_CREDENTIALS_INVALID: 401,
      STAFF_LOCKED: 429,
      // ADR 0122: a staff invitation whose email could not go.
      STAFF_INVITE_NOT_SENT: 503,
      PRODUCT_NOT_ENABLED: 402,
      PRODUCT_READ_ONLY: 402,
      IDENTITY_OTP_RESEND_TOO_SOON: 429,
      IDENTITY_OTP_RESEND_LIMIT: 429,
      IDENTITY_ACCOUNT_LOCKED: 429,
      IDENTITY_INVITE_RESEND_TOO_SOON: 429,
      IDENTITY_STEP_UP_LOCKED: 429,
      IDENTITY_RECOVERY_BLOCKED: 429,
      DOCUMENTS_PDF_UNAVAILABLE: 503,
      DOCUMENTS_PDF_FAILED: 502,
      FILES_UNAVAILABLE: 503,
      FILE_TOO_LARGE: 413,
      FILE_TYPE_NOT_ALLOWED: 415,
      FILE_TYPE_MISMATCH: 415,
    });
  });

  it('answers 429 for exactly the refusals the contract tells clients to wait on (ADR 0080)', () => {
    const waits = Object.entries(STATUS_OF_REFUSAL)
      .filter(([, status]) => status === 429)
      .map(([code]) => code);
    expect(waits.sort()).toEqual(
      [...WAIT_REFUSALS, ...STAFF_WAIT_REFUSALS].sort(),
    );
  });

  it('tells staff clients to wait only on refusals core has (ADR 0122)', () => {
    const codes: string[] = Object.values(STAFF_ERRORS);
    for (const code of STAFF_WAIT_REFUSALS) {
      expect(codes).toContain(code);
    }
  });

  it('says in Retry-After how many whole seconds to wait', () => {
    const locked = new DomainError('IDENTITY_ACCOUNT_LOCKED', 'Wait.', {
      kind: 'forbidden',
      details: { retryAfterSeconds: 41.2 },
    });

    expect(withStatusOfRefusal(locked)).toMatchObject({
      status: 429,
      headers: { 'Retry-After': '42' },
      details: { retryAfterSeconds: 41.2 },
    });
  });

  it('sends no Retry-After when the refusal does not say how long', () => {
    const vague = new DomainError('IDENTITY_OTP_RESEND_LIMIT', 'Wait.', {
      kind: 'conflict',
    });
    const notWaiting = new DomainError('PRODUCT_NOT_ENABLED', 'No.', {
      kind: 'forbidden',
      details: { retryAfterSeconds: 5 },
    });

    expect(withStatusOfRefusal(vague)).toMatchObject({ headers: {} });
    expect(withStatusOfRefusal(notWaiting)).toMatchObject({ headers: {} });
  });

  it.each(Object.entries(STATUS_OF_REFUSAL))(
    'gives %s the status %d, and keeps its code, message and details',
    (code, status) => {
      const refusal = new DomainError(code, 'The business said no.', {
        kind: 'forbidden',
        details: { product: 'sales' },
      });

      const answered = withStatusOfRefusal(refusal);

      expect(answered).toBeInstanceOf(AppError);
      expect(answered).toMatchObject({
        code,
        status,
        message: 'The business said no.',
        details: { product: 'sales' },
        cause: refusal,
      });
    },
  );

  it('leaves every other refusal to the status of its kind', () => {
    const refusal = new DomainError('LEDGER_PERIOD_CLOSED', 'Closed.', {
      kind: 'conflict',
    });

    expect(withStatusOfRefusal(refusal)).toBe(refusal);
  });

  it('leaves anything that is not a refusal of the business as it is', () => {
    const crash = new Error('connect failed');
    const already = new AppError('UNAUTHENTICATED', 401, 'Sign in.');

    expect(withStatusOfRefusal(crash)).toBe(crash);
    expect(withStatusOfRefusal(already)).toBe(already);
    expect(withStatusOfRefusal(undefined)).toBe(undefined);
    expect(withStatusOfRefusal('text')).toBe('text');
  });
});
