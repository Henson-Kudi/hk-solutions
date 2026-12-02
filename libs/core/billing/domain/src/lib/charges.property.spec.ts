import { Money } from '@hk/platform/universal';
import fc from 'fast-check';
import {
  cancelCharge,
  chargeAt,
  issueCharge,
  settleCharge,
  type Charge,
} from './charges';
import { valueOf } from './pricing.fixtures';

/**
 * ⚑ Money path: rules that hold for EVERY charge and payment (ADR 0048),
 * checked on generated cases. Written before the code; each is
 * `it.failing` until the implementation PR turns it into `it` and changes
 * nothing else here.
 *
 * The rule under all of them: money is never made and never lost. What
 * comes in (a payment, credit already used) always equals what it becomes
 * (a paid charge, credit).
 */

const RUNS = { numRuns: 300 };
const ISSUED = Date.UTC(2026, 3, 8, 8);
const DAY = 86_400_000;

const xaf = (amount: string): Money => Money.of(amount, 'XAF');
const francs = fc.integer({ min: 0, max: 5_000_000 }).map(String);

/** A charge as issued, from any amount and any credit. */
const issued = fc
  .record({
    amount: francs,
    credit: francs,
    validDays: fc.integer({ min: 1, max: 30 }),
  })
  .map((drawn) => ({
    ...drawn,
    result: valueOf(
      issueCharge({
        id: 'charge-1',
        kind: 'renewal',
        currency: 'XAF',
        amount: drawn.amount,
        credit: drawn.credit,
        collection: 'manual',
        issuedAt: new Date(ISSUED).toISOString(),
        expiresAt: new Date(ISSUED + drawn.validDays * DAY).toISOString(),
      }),
    ),
  }));

describe('every charge issued', () => {
  it.failing(
    'splits its amount into credit used and what is due, and uses no more credit than there is',
    () => {
      fc.assert(
        fc.property(issued, ({ amount, credit, result }) => {
          const { charge, creditLeft } = result;
          expect(
            xaf(charge.creditApplied).plus(xaf(charge.due)).equals(xaf(amount)),
          ).toBe(true);
          expect(
            xaf(charge.creditApplied).plus(xaf(creditLeft)).equals(xaf(credit)),
          ).toBe(true);
          expect(xaf(charge.due).isNegative()).toBe(false);
          expect(xaf(creditLeft).isNegative()).toBe(false);
          // Credit is used before anything is asked for.
          expect(xaf(charge.due).isZero() || xaf(creditLeft).isZero()).toBe(
            true,
          );
          expect(charge.status).toBe(
            xaf(charge.due).isZero() ? 'PAID' : 'OPEN',
          );
        }),
        RUNS,
      );
    },
  );
});

describe('every payment', () => {
  const payments = fc.record({
    // What is paid: often exactly what is due, sometimes anything.
    exact: fc.boolean(),
    other: fc.integer({ min: 1, max: 6_000_000 }).map(String),
    // When: from the issue to well past any expiry.
    after: fc.integer({ min: 0, max: 40 * DAY }),
  });

  /** The value a charge holds: what was credited to it, and what was paid for it. */
  const held = (charge: Charge): Money =>
    charge.status === 'OPEN'
      ? xaf(charge.creditApplied)
      : charge.status === 'PAID'
        ? xaf(charge.amount)
        : xaf('0');

  it.failing(
    'neither makes nor loses money: what comes in is what the charge holds plus the credit',
    () => {
      fc.assert(
        fc.property(issued, payments, ({ result }, drawn) => {
          const before = result.charge;
          // A charge credit paid in full has nothing due: pay "other" for it.
          const amount =
            drawn.exact && !xaf(before.due).isZero() ? before.due : drawn.other;
          const settlement = valueOf(
            settleCharge({
              charge: before,
              payment: {
                amount,
                currency: 'XAF',
                receivedAt: new Date(ISSUED + drawn.after).toISOString(),
              },
            }),
          );
          const cameIn = held(before).plus(xaf(amount));
          const became = held(settlement.charge).plus(xaf(settlement.credit));
          expect(became.equals(cameIn)).toBe(true);
          expect(xaf(settlement.credit).isNegative()).toBe(false);
        }),
        RUNS,
      );
    },
  );

  it.failing(
    'settles only an open charge, in time, for exactly what is due',
    () => {
      fc.assert(
        fc.property(issued, payments, ({ result, validDays }, drawn) => {
          const before = result.charge;
          const amount =
            drawn.exact && !xaf(before.due).isZero() ? before.due : drawn.other;
          const settlement = valueOf(
            settleCharge({
              charge: before,
              payment: {
                amount,
                currency: 'XAF',
                receivedAt: new Date(ISSUED + drawn.after).toISOString(),
              },
            }),
          );
          const shouldSettle =
            before.status === 'OPEN' &&
            drawn.after < validDays * DAY &&
            xaf(amount).equals(xaf(before.due));
          expect(settlement.outcome).toBe(shouldSettle ? 'paid' : 'credited');
          if (settlement.outcome === 'paid') {
            expect(settlement.charge.status).toBe('PAID');
            expect(xaf(settlement.credit).isZero()).toBe(true);
          } else {
            expect(settlement.charge.status).not.toBe(
              before.status === 'PAID' ? 'OPEN' : 'PAID',
            );
            // The whole payment is credit, never less.
            expect(
              xaf(settlement.credit).compare(xaf(amount)),
            ).toBeGreaterThanOrEqual(0);
          }
        }),
        RUNS,
      );
    },
  );

  it.failing(
    'is never taken twice: paying a paid charge again credits all of it',
    () => {
      fc.assert(
        fc.property(issued, ({ result }) => {
          fc.pre(result.charge.status === 'OPEN');
          const receivedAt = new Date(ISSUED + 1).toISOString();
          const payment = {
            amount: result.charge.due,
            currency: 'XAF',
            receivedAt,
          };
          const first = valueOf(
            settleCharge({ charge: result.charge, payment }),
          );
          expect(first.outcome).toBe('paid');
          const second = valueOf(
            settleCharge({ charge: first.charge, payment }),
          );
          expect(second).toMatchObject({
            outcome: 'credited',
            reason: 'not_open',
            credit: result.charge.due,
          });
          expect(second.charge).toEqual(first.charge);
        }),
        RUNS,
      );
    },
  );
});

describe('every charge that ends unpaid', () => {
  it.failing('gives back exactly the credit it had used, once', () => {
    fc.assert(
      fc.property(
        issued,
        fc.boolean(),
        ({ result, validDays }, byCancelling) => {
          fc.pre(result.charge.status === 'OPEN');
          const later = new Date(ISSUED + (validDays + 1) * DAY).toISOString();
          const ended = byCancelling
            ? valueOf(cancelCharge({ charge: result.charge }))
            : valueOf(chargeAt({ charge: result.charge, now: later }));
          expect(ended.creditReturned).toBe(result.charge.creditApplied);
          expect(ended.charge.status).toBe(
            byCancelling ? 'CANCELLED' : 'EXPIRED',
          );
          // Nothing more comes back afterwards.
          expect(
            valueOf(chargeAt({ charge: ended.charge, now: later }))
              .creditReturned,
          ).toBe('0');
        },
      ),
      RUNS,
    );
  });
});
