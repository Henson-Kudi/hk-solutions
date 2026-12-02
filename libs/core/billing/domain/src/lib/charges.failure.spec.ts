import {
  CHARGE_ERRORS,
  cancelCharge,
  chargeAt,
  chargeExpiryOf,
  issueCharge,
  renewalIssueAt,
  settleCharge,
  type Charge,
  type ChargePolicy,
} from './charges';
import { outcomeOf, valueOf } from './pricing.fixtures';

/**
 * ⚑ Money path: charges and what a payment settles (ADR 0048). These
 * tests were written before the code, against the contract in charges.ts.
 * Each is marked `it.failing` until the implementation PR, which turns it
 * into `it` and changes nothing else here.
 *
 * Every amount and id is invented.
 */

const INVALID = CHARGE_ERRORS.FIELD_INVALID;
const POLICY: ChargePolicy = {
  graceDays: 7,
  renewalLeadDays: 7,
  chargeValidDays: 7,
};

/** A renewal of 23 000 francs, issued a week before 15 April, payable until the grace ends. */
const charge = (overrides: Partial<Charge> = {}): Charge => ({
  id: 'charge-1',
  kind: 'renewal',
  currency: 'XAF',
  amount: '23000',
  creditApplied: '0',
  due: '23000',
  status: 'OPEN',
  collection: 'manual',
  issuedAt: '2026-04-08T08:00:00.000Z',
  expiresAt: '2026-04-22T08:00:00.000Z',
  paidAt: null,
  ...overrides,
});

describe('when a renewal charge is issued', () => {
  it.failing('is the lead days before the period ends', () => {
    expect(
      valueOf(
        renewalIssueAt({
          periodEndsAt: '2026-04-15T08:00:00.000Z',
          renewalLeadDays: 7,
        }),
      ),
    ).toBe('2026-04-08T08:00:00.000Z');
    expect(
      valueOf(
        renewalIssueAt({
          periodEndsAt: '2026-04-15T08:00:00.000Z',
          renewalLeadDays: 0,
        }),
      ),
    ).toBe('2026-04-15T08:00:00.000Z');
    expect(
      valueOf(
        renewalIssueAt({
          periodEndsAt: '2026-03-03T08:00:00.000Z',
          renewalLeadDays: 14,
        }),
      ),
    ).toBe('2026-02-17T08:00:00.000Z');
  });

  it.failing('is refused for an end or a lead that makes no sense', () => {
    expect(
      outcomeOf(renewalIssueAt({ periodEndsAt: 'soon', renewalLeadDays: 7 })),
    ).toBe(`${INVALID} periodEndsAt invalid`);
    for (const renewalLeadDays of [-1, 1.5, Number.NaN]) {
      expect(
        outcomeOf(
          renewalIssueAt({
            periodEndsAt: '2026-04-15T08:00:00.000Z',
            renewalLeadDays,
          }),
        ),
      ).toBe(`${INVALID} renewalLeadDays invalid`);
    }
  });
});

describe('until when a charge can be paid', () => {
  const expiry = (change: Partial<Parameters<typeof chargeExpiryOf>[0]>) =>
    chargeExpiryOf({
      kind: 'renewal',
      issuedAt: '2026-04-08T08:00:00.000Z',
      previousEndsAt: '2026-04-15T08:00:00.000Z',
      periodEndsAt: null,
      policy: POLICY,
      ...change,
    });

  it.failing(
    'is the end of the grace for a renewal: after it, a payment would be a restart',
    () => {
      expect(valueOf(expiry({}))).toBe('2026-04-22T08:00:00.000Z');
      expect(valueOf(expiry({ policy: { ...POLICY, graceDays: 0 } }))).toBe(
        '2026-04-15T08:00:00.000Z',
      );
    },
  );

  it.failing('is the end of the period for something added to it', () => {
    expect(
      valueOf(
        expiry({
          kind: 'addition',
          issuedAt: '2026-03-25T08:00:00.000Z',
          previousEndsAt: null,
          periodEndsAt: '2026-04-15T08:00:00.000Z',
        }),
      ),
    ).toBe('2026-04-15T08:00:00.000Z');
  });

  it.failing(
    'is the valid days after issue for a first period or a restart',
    () => {
      for (const kind of ['first', 'restart'] as const) {
        expect(
          valueOf(
            expiry({
              kind,
              issuedAt: '2026-03-20T10:00:00.000Z',
              previousEndsAt: null,
            }),
          ),
        ).toBe('2026-03-27T10:00:00.000Z');
      }
    },
  );

  it.failing(
    'is refused when what it needs is missing, or it would expire as it is issued',
    () => {
      expect(outcomeOf(expiry({ previousEndsAt: null }))).toBe(
        `${INVALID} previousEndsAt required`,
      );
      expect(
        outcomeOf(expiry({ kind: 'addition', previousEndsAt: null })),
      ).toBe(`${INVALID} periodEndsAt required`);
      expect(outcomeOf(expiry({ kind: 'gift' as 'first' }))).toBe(
        `${INVALID} kind invalid`,
      );
      expect(outcomeOf(expiry({ issuedAt: 'now' }))).toBe(
        `${INVALID} issuedAt invalid`,
      );
      expect(outcomeOf(expiry({ policy: { ...POLICY, graceDays: -1 } }))).toBe(
        `${INVALID} policy invalid`,
      );
      // Added after the period ended: nothing left to add to.
      expect(
        outcomeOf(
          expiry({
            kind: 'addition',
            issuedAt: '2026-04-15T08:00:00.000Z',
            previousEndsAt: null,
            periodEndsAt: '2026-04-15T08:00:00.000Z',
          }),
        ),
      ).toBe(`${INVALID} expiresAt not_after_issue`);
      expect(
        outcomeOf(
          expiry({
            kind: 'first',
            previousEndsAt: null,
            policy: { ...POLICY, chargeValidDays: 0 },
          }),
        ),
      ).toBe(`${INVALID} expiresAt not_after_issue`);
    },
  );
});

describe('issuing a charge', () => {
  const issue = (change: Partial<Parameters<typeof issueCharge>[0]> = {}) =>
    issueCharge({
      id: 'charge-1',
      kind: 'renewal',
      currency: 'XAF',
      amount: '23000',
      credit: '0',
      collection: 'manual',
      issuedAt: '2026-04-08T08:00:00.000Z',
      expiresAt: '2026-04-22T08:00:00.000Z',
      ...change,
    });

  it.failing(
    'makes it open for its whole amount when the business has no credit',
    () => {
      expect(valueOf(issue())).toEqual({ charge: charge(), creditLeft: '0' });
    },
  );

  it.failing('uses the business’s credit first', () => {
    expect(valueOf(issue({ credit: '5000' }))).toEqual({
      charge: charge({ creditApplied: '5000', due: '18000' }),
      creditLeft: '0',
    });
  });

  it.failing(
    'is paid at once when credit covers it, and leaves the rest of the credit',
    () => {
      expect(valueOf(issue({ credit: '30000' }))).toEqual({
        charge: charge({
          creditApplied: '23000',
          due: '0',
          status: 'PAID',
          paidAt: '2026-04-08T08:00:00.000Z',
        }),
        creditLeft: '7000',
      });
      expect(valueOf(issue({ credit: '23000' }))).toMatchObject({
        charge: { status: 'PAID', due: '0' },
        creditLeft: '0',
      });
    },
  );

  it.failing('is paid at once when there is nothing to collect', () => {
    expect(valueOf(issue({ amount: '0', credit: '4000' }))).toEqual({
      charge: charge({
        amount: '0',
        due: '0',
        status: 'PAID',
        paidAt: '2026-04-08T08:00:00.000Z',
      }),
      creditLeft: '4000',
    });
  });

  it.failing(
    'keeps two decimals in dirhams, and records who starts the payment',
    () => {
      expect(
        valueOf(
          issue({
            currency: 'AED',
            amount: '221.30',
            credit: '21.3',
            collection: 'automatic',
          }),
        ),
      ).toEqual({
        charge: charge({
          currency: 'AED',
          amount: '221.30',
          creditApplied: '21.30',
          due: '200.00',
          collection: 'automatic',
        }),
        creditLeft: '0.00',
      });
    },
  );

  it.failing.each([
    ['a negative amount', { amount: '-1' }, 'amount invalid'],
    ['an amount with decimals in francs', { amount: '10.5' }, 'amount invalid'],
    ['an amount that is not a number', { amount: 'ten' }, 'amount invalid'],
    ['negative credit', { credit: '-1' }, 'credit invalid'],
    [
      'a currency that is not a three-letter code',
      { currency: 'xaf' },
      'currency invalid',
    ],
    ['a kind that does not exist', { kind: 'gift' as 'first' }, 'kind invalid'],
    [
      'a way to collect that does not exist',
      { collection: 'cash' as 'manual' },
      'collection invalid',
    ],
    ['no id', { id: '' }, 'id invalid'],
    ['an issue time that is not one', { issuedAt: 'now' }, 'issuedAt invalid'],
    [
      'an expiry at its issue',
      { expiresAt: '2026-04-08T08:00:00.000Z' },
      'expiresAt not_after_issue',
    ],
    [
      'an expiry before its issue',
      { expiresAt: '2026-04-01T08:00:00.000Z' },
      'expiresAt not_after_issue',
    ],
  ])('is refused with %s', (_what, change, reason) => {
    expect(outcomeOf(issue(change))).toBe(`${INVALID} ${reason}`);
  });
});

describe('a payment for a charge', () => {
  const pay = (
    amount: string,
    receivedAt: string,
    of: Charge = charge(),
    currency = 'XAF',
  ) => settleCharge({ charge: of, payment: { amount, currency, receivedAt } });

  it.failing(
    'settles it when it is exactly what is due, received while it is open',
    () => {
      expect(valueOf(pay('23000', '2026-04-20T08:00:00.000Z'))).toEqual({
        outcome: 'paid',
        charge: charge({ status: 'PAID', paidAt: '2026-04-20T08:00:00.000Z' }),
        credit: '0',
      });
      // The last instant it is open.
      expect(valueOf(pay('23000', '2026-04-22T07:59:59.999Z')).outcome).toBe(
        'paid',
      );
    },
  );

  it.failing('settles what is due after credit, not the whole amount', () => {
    const partCredit = charge({ creditApplied: '5000', due: '18000' });
    expect(
      valueOf(pay('18000', '2026-04-20T08:00:00.000Z', partCredit)),
    ).toMatchObject({ outcome: 'paid', credit: '0' });
    expect(
      valueOf(pay('23000', '2026-04-20T08:00:00.000Z', partCredit)),
    ).toMatchObject({
      outcome: 'credited',
      reason: 'amount_mismatch',
      credit: '23000',
    });
  });

  it.failing(
    'becomes credit when it is received once the charge has expired, with the credit the charge had used',
    () => {
      expect(valueOf(pay('23000', '2026-04-22T08:00:00.000Z'))).toEqual({
        outcome: 'credited',
        reason: 'expired',
        charge: charge({ status: 'EXPIRED' }),
        credit: '23000',
      });
      const partCredit = charge({ creditApplied: '5000', due: '18000' });
      expect(
        valueOf(pay('18000', '2026-05-25T12:30:00.000Z', partCredit)),
      ).toEqual({
        outcome: 'credited',
        reason: 'expired',
        charge: { ...partCredit, status: 'EXPIRED' },
        credit: '23000',
      });
    },
  );

  it.failing(
    'becomes credit, whole, when it is less or more than what is due: no part payments',
    () => {
      for (const amount of ['10000', '22999', '23001', '46000']) {
        expect(valueOf(pay(amount, '2026-04-20T08:00:00.000Z'))).toEqual({
          outcome: 'credited',
          reason: 'amount_mismatch',
          // Still open: it can yet be paid in full.
          charge: charge(),
          credit: amount,
        });
      }
    },
  );

  it.failing(
    'becomes credit when the charge was already paid, expired or cancelled: nothing is paid twice',
    () => {
      for (const status of ['PAID', 'EXPIRED', 'CANCELLED'] as const) {
        const closed = charge({
          status,
          paidAt: status === 'PAID' ? '2026-04-19T08:00:00.000Z' : null,
        });
        expect(
          valueOf(pay('23000', '2026-04-20T08:00:00.000Z', closed)),
        ).toEqual({
          outcome: 'credited',
          reason: 'not_open',
          charge: closed,
          credit: '23000',
        });
      }
    },
  );

  it.failing(
    'gives one reason, in order: not open, then expired, then the amount',
    () => {
      const paid = charge({
        status: 'PAID',
        paidAt: '2026-04-19T08:00:00.000Z',
      });
      expect(valueOf(pay('1', '2026-06-01T00:00:00.000Z', paid))).toMatchObject(
        { reason: 'not_open' },
      );
      expect(valueOf(pay('1', '2026-06-01T00:00:00.000Z'))).toMatchObject({
        reason: 'expired',
        credit: '1',
      });
    },
  );

  it.failing(
    'is refused when it is not a payment at all, or is in another currency',
    () => {
      for (const amount of ['0', '-5', '1.5', 'ten']) {
        expect([
          amount,
          outcomeOf(pay(amount, '2026-04-20T08:00:00.000Z')),
        ]).toEqual([amount, `${INVALID} amount invalid`]);
      }
      expect(outcomeOf(pay('23000', 'yesterday'))).toBe(
        `${INVALID} receivedAt invalid`,
      );
      expect(
        outcomeOf(pay('23000.00', '2026-04-20T08:00:00.000Z', charge(), 'AED')),
      ).toBe(`${INVALID} currency invalid`);
    },
  );
});

describe('a charge as time passes', () => {
  it.failing(
    'expires when its time comes, giving back the credit it had used',
    () => {
      const partCredit = charge({ creditApplied: '5000', due: '18000' });
      expect(
        valueOf(
          chargeAt({ charge: partCredit, now: '2026-04-22T07:59:59.999Z' }),
        ),
      ).toEqual({ charge: partCredit, creditReturned: '0' });
      expect(
        valueOf(
          chargeAt({ charge: partCredit, now: '2026-04-22T08:00:00.000Z' }),
        ),
      ).toEqual({
        charge: { ...partCredit, status: 'EXPIRED' },
        creditReturned: '5000',
      });
    },
  );

  it.failing('stays as it is once paid, expired or cancelled', () => {
    for (const status of ['PAID', 'EXPIRED', 'CANCELLED'] as const) {
      const closed = charge({ status, creditApplied: '5000', due: '18000' });
      expect(
        valueOf(chargeAt({ charge: closed, now: '2027-01-01T00:00:00.000Z' })),
      ).toEqual({ charge: closed, creditReturned: '0' });
    }
    expect(outcomeOf(chargeAt({ charge: charge(), now: 'later' }))).toBe(
      `${INVALID} now invalid`,
    );
  });
});

describe('cancelling a charge', () => {
  it.failing('closes an open one and gives back the credit it had used', () => {
    const partCredit = charge({ creditApplied: '5000', due: '18000' });
    expect(valueOf(cancelCharge({ charge: partCredit }))).toEqual({
      charge: { ...partCredit, status: 'CANCELLED' },
      creditReturned: '5000',
    });
    expect(valueOf(cancelCharge({ charge: charge() })).creditReturned).toBe(
      '0',
    );
  });

  it.failing('is refused once it is paid, expired or cancelled', () => {
    for (const status of ['PAID', 'EXPIRED', 'CANCELLED'] as const) {
      expect(outcomeOf(cancelCharge({ charge: charge({ status }) }))).toBe(
        CHARGE_ERRORS.CHARGE_NOT_OPEN,
      );
    }
  });
});
