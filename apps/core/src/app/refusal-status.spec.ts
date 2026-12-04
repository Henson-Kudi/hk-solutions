import { AppError } from '@hk/platform/errors';
import { DomainError } from '@hk/platform/universal';
import { STATUS_OF_REFUSAL, withStatusOfRefusal } from './refusal-status';

/**
 * The table and the function. That the interceptor is installed and
 * answers 401 and 402 over HTTP is in gateway.integration.spec.ts.
 */
describe('the status of a refusal over HTTP', () => {
  it('is 401 for a session that is not live and for a wrong password, 402 for a product the business lacks', () => {
    // Written out, so that a change to this table is a change to this test.
    expect(STATUS_OF_REFUSAL).toEqual({
      IDENTITY_SESSION_INVALID: 401,
      IDENTITY_CREDENTIALS_INVALID: 401,
      PRODUCT_NOT_ENABLED: 402,
      PRODUCT_READ_ONLY: 402,
    });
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
