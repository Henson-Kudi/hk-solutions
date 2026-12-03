import {
  CM_BOOK,
  CM_BOOK_V2,
  SUBSCRIPTION_ERRORS,
  type Subscription,
} from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { BILLING_STAFF_PERMISSIONS, createBilling } from './billing';
import {
  CHARGING_ERRORS,
  CHARGING_USE_CASES,
  createCharging,
} from './charging';
import {
  chargeRepositoryConformance,
  creditLedgerConformance,
  paymentLogConformance,
} from './conformance';
import {
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBillingPolicy,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
  createRecordingBillingAudit,
  createRecordingClaims,
} from './in-memory';
import type { Actor, BusinessScope, StaffActor } from './ports';

/**
 * ⚑ Money path: billing's use cases, part 2 (ADR 0050): a charge for a
 * period, and what a confirmed payment does. The use-case tests were
 * written before the code, against the contract in charging.ts. Each is
 * marked `it.failing` until the implementation PR, which turns it into
 * `it` and changes nothing else here.
 *
 * The storage tests at the top are not: they test the in-memory storage
 * this file uses, which exists already.
 *
 * The business is in Douala (UTC+1). It starts on 15 March at 09:00 UTC
 * with a 30-day trial, which ends on 14 April at 09:00 UTC; the grace is 7
 * days. Sales and Inventory cost 23 000 francs a month. Every price, id
 * and name is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const ELSEWHERE: BusinessScope = {
  tenantId: id(0xf002),
  businessId: id(0xb002),
};
const COUNTRY = CM_BOOK.country;
const START = '2026-03-15T09:00:00.000Z';
const TRIAL_END = '2026-04-14T09:00:00.000Z';

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['billing:view'],
};
const cashier: Actor = { userId: id(0xa3), isOwner: false, permissions: [] };
const pricing: StaffActor = {
  staffId: id(0x5a1),
  permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
};

/** A business with a subscription on trial, and nothing charged yet. */
const world = async (book: unknown = CM_BOOK) => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock(START);
  const audit = createRecordingBillingAudit();
  const usage = createFixedUsage();
  const claims = createRecordingClaims();
  const profiles = createFixedBusinessProfiles(
    {
      [`${SHOP.tenantId}/${SHOP.businessId}`]: {
        country: COUNTRY,
        timeZone: 'Africa/Douala',
      },
      [`${ELSEWHERE.tenantId}/${ELSEWHERE.businessId}`]: {
        country: COUNTRY,
        timeZone: 'Africa/Douala',
      },
    },
    { [COUNTRY]: ['XAF'] },
  );
  const billing = createBilling({
    ...store,
    profiles,
    usage,
    trials: createFakeTrialStarter(clock),
    clock,
    newId: sequentialIds(0x9),
  });
  const charging = createCharging({
    ...store,
    claims,
    profiles,
    usage,
    policy: createFixedBillingPolicy(),
    clock,
    newId: sequentialIds(0xc),
    audit,
  });
  await billing.publishPriceBook({ staff: pricing, book });
  await billing.startSubscription({
    scope: SHOP,
    actor: owner,
    products: ['sales', 'inventory'],
    cycle: 'monthly',
  });

  const issue = () => charging.issuePeriodCharge({ scope: SHOP });
  const pay = (
    chargeId: string,
    amount: string,
    receivedAt: string,
    paymentId = 'pay-1',
    currency = 'XAF',
  ) =>
    charging.confirmPayment({
      scope: SHOP,
      chargeId,
      paymentId,
      amount,
      currency,
      receivedAt,
    });
  const account = () => charging.getAccount({ scope: SHOP, actor: owner });
  /** Changes the stored subscription directly, as part 3's use cases will. */
  const change = async (patch: Partial<Subscription>) => {
    await store.unitOfWork.tenant(SHOP, async () => {
      const stored = await store.subscriptions.getSubscription();
      if (!stored) throw new Error('no subscription');
      await store.subscriptions.saveSubscription({
        ...stored,
        subscription: { ...stored.subscription, ...patch },
      });
    });
  };
  return {
    store,
    clock,
    audit,
    usage,
    claims,
    billing,
    charging,
    issue,
    pay,
    account,
    change,
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['field']].filter(Boolean).join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of [
    ...chargeRepositoryConformance,
    ...creditLedgerConformance,
    ...paymentLogConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryBillingStore()));
  }
});

describe('the charging use cases', () => {
  it('all need the server', () => {
    expect(
      Object.values(CHARGING_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('issuing the charge for a period', () => {
  it.failing(
    'during a trial, charges the first period, payable until the trial’s grace ends',
    async () => {
      const made = await world();
      made.clock.set('2026-03-20T09:00:00.000Z');
      const issued = await made.issue();
      expect(issued.charge).toEqual({
        id: '0000000c-0000-7000-8000-000000000001',
        kind: 'renewal',
        currency: 'XAF',
        amount: '23000',
        creditApplied: '0',
        due: '23000',
        status: 'OPEN',
        collection: 'manual',
        issuedAt: '2026-03-20T09:00:00.000Z',
        // The trial's end and 7 days of grace.
        expiresAt: '2026-04-21T09:00:00.000Z',
        paidAt: null,
      });
      expect(issued.terms).toMatchObject({
        priceBookId: 'book-cm-1',
        priceBookVersion: 1,
        products: ['sales', 'inventory'],
        cycle: 'monthly',
        usage: {},
        quote: { total: '23000' },
      });
      expect((await made.account()).openCharge).toEqual(issued);
    },
  );

  it.failing('gives the charge already open, and never a second', async () => {
    const made = await world();
    const first = await made.issue();
    made.clock.set('2026-03-22T09:00:00.000Z');
    made.usage.set({ users: 9 });
    expect(await made.issue()).toEqual(first);
    expect((await made.account()).charges).toHaveLength(1);
  });

  it.failing(
    'fixes what the business uses when it is issued: extras are on it',
    async () => {
      const made = await world();
      made.usage.set({ users: 4 });
      const issued = await made.issue();
      // 2 users included, 4 in use: 2 extra at 1 500.
      expect(issued.charge.amount).toBe('26000');
      expect(issued.terms).toMatchObject({
        usage: { users: 4 },
        quote: { extras: { users: 2 } },
      });
    },
  );

  it.failing('records who starts the payment', async () => {
    const made = await world();
    expect(
      (
        await made.charging.issuePeriodCharge({
          scope: SHOP,
          collection: 'automatic',
        })
      ).charge.collection,
    ).toBe('automatic');
  });

  it.failing(
    'is refused for a business with no subscription, or a cancelled one within its grace',
    async () => {
      const made = await world();
      expect(
        await errorOf(() =>
          made.charging.issuePeriodCharge({ scope: ELSEWHERE }),
        ),
      ).toBe(CHARGING_ERRORS.SUBSCRIPTION_NOT_FOUND);
      await made.change({ cancelled: true });
      expect(await errorOf(() => made.issue())).toBe(
        SUBSCRIPTION_ERRORS.CANCELLED,
      );
      expect((await made.account()).charges).toEqual([]);
    },
  );

  it.failing(
    'applies what was asked to be removed before it was issued',
    async () => {
      const made = await world();
      await made.change({
        pending: {
          removeProducts: ['inventory'],
          cycle: null,
          priceBook: null,
        },
      });
      const issued = await made.issue();
      expect(issued.charge.amount).toBe('15000');
      expect(issued.terms.products).toEqual(['sales']);
    },
  );
});

describe('a payment that settles its charge', () => {
  it.failing(
    'gives the first period from the trial’s end, and writes what it gives',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      const confirmed = await made.pay(
        charge.id,
        '23000',
        '2026-03-25T12:00:00.000Z',
      );
      expect(confirmed.replayed).toBe(false);
      expect(confirmed.record).toEqual({
        paymentId: 'pay-1',
        chargeId: charge.id,
        amount: '23000',
        currency: 'XAF',
        receivedAt: '2026-03-25T12:00:00.000Z',
        outcome: 'paid',
        reason: null,
      });
      // Paid early: no trial day is lost. 14 April in Douala, so the 14th of each month.
      const period = {
        startsAt: TRIAL_END,
        endsAt: '2026-05-14T09:00:00.000Z',
      };
      expect(confirmed.subscription).toMatchObject({
        subscription: {
          period,
          anchorDay: 14,
          priceBookId: 'book-cm-1',
          products: ['sales', 'inventory'],
        },
        version: 2,
      });
      expect(made.claims.written).toEqual([
        {
          scope: SHOP,
          items: [
            { product: 'core', included: { users: 2, branches: 1 }, ...period },
            { product: 'sales', included: {}, ...period },
            { product: 'inventory', included: { warehouses: 1 }, ...period },
          ],
        },
      ]);
      const after = await made.account();
      expect(after.openCharge).toBeNull();
      expect(after.charges[0]?.charge).toMatchObject({
        status: 'PAID',
        paidAt: '2026-03-25T12:00:00.000Z',
      });
      expect(after.credit).toEqual({});
    },
  );

  it.failing('is counted once: confirmed again, it does nothing', async () => {
    const made = await world();
    const { charge } = await made.issue();
    const first = await made.pay(
      charge.id,
      '23000',
      '2026-03-25T12:00:00.000Z',
    );
    const again = await made.pay(
      charge.id,
      '23000',
      '2026-03-25T12:00:00.000Z',
    );
    expect(again).toEqual({ ...first, replayed: true });
    expect(made.claims.written).toHaveLength(1);
    expect((await made.account()).credit).toEqual({});
  });

  it.failing(
    'is refused when its id was confirmed for another amount or charge',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      await made.pay(charge.id, '23000', '2026-03-25T12:00:00.000Z');
      expect(
        await errorOf(() =>
          made.pay(charge.id, '5000', '2026-03-25T12:00:00.000Z'),
        ),
      ).toBe(CHARGING_ERRORS.PAYMENT_MISMATCH);
      expect(
        await errorOf(() =>
          made.pay(id(0xdead), '23000', '2026-03-25T12:00:00.000Z'),
        ),
      ).toBe(CHARGING_ERRORS.PAYMENT_MISMATCH);
      expect(
        await errorOf(() =>
          made.pay(
            charge.id,
            '23000',
            '2026-03-25T12:00:00.000Z',
            'pay-1',
            'AED',
          ),
        ),
      ).toBe(CHARGING_ERRORS.PAYMENT_MISMATCH);
    },
  );

  it.failing(
    'renews from the old end when paid within the grace, and not before the lead days',
    async () => {
      const made = await world();
      const first = await made.issue();
      await made.pay(first.charge.id, '23000', '2026-03-25T12:00:00.000Z');
      // The period ends on 14 May: its renewal is issued from 7 May.
      made.clock.set('2026-05-01T09:00:00.000Z');
      expect(await errorOf(() => made.issue())).toBe(
        CHARGING_ERRORS.CHARGE_TOO_EARLY,
      );
      made.clock.set('2026-05-07T09:00:00.000Z');
      const renewal = await made.issue();
      expect(renewal.charge).toMatchObject({
        kind: 'renewal',
        amount: '23000',
        expiresAt: '2026-05-21T09:00:00.000Z',
      });
      // Paid four days late: the period still began on 14 May.
      const confirmed = await made.pay(
        renewal.charge.id,
        '23000',
        '2026-05-18T10:00:00.000Z',
        'pay-2',
      );
      expect(confirmed.subscription).toMatchObject({
        subscription: {
          period: {
            startsAt: '2026-05-14T09:00:00.000Z',
            endsAt: '2026-06-14T09:00:00.000Z',
          },
          anchorDay: 14,
        },
        version: 3,
      });
      expect(made.claims.written).toHaveLength(2);
    },
  );

  it.failing('is paid as issued: what changed afterwards waits', async () => {
    const made = await world();
    made.usage.set({ users: 4 });
    await made.change({
      pending: { removeProducts: ['inventory'], cycle: null, priceBook: null },
    });
    const issued = await made.issue();
    // 5 000 + 10 000 + 2 extra users at 1 500.
    expect(issued.charge.amount).toBe('18000');
    // After it was issued: more users, and a switch to yearly.
    made.usage.set({ users: 10 });
    await made.change({
      pending: {
        removeProducts: ['inventory'],
        cycle: 'yearly',
        priceBook: null,
      },
    });
    const confirmed = await made.pay(
      issued.charge.id,
      '18000',
      '2026-03-25T12:00:00.000Z',
    );
    expect(confirmed.record.outcome).toBe('paid');
    expect(confirmed.subscription.subscription).toMatchObject({
      products: ['sales'],
      cycle: 'monthly',
      // The removal was on the charge; the switch was asked after it.
      pending: { removeProducts: [], cycle: 'yearly', priceBook: null },
    });
    expect(made.claims.written[0]?.items.map((item) => item.product)).toEqual([
      'core',
      'sales',
    ]);
  });

  it.failing(
    'starts a business with no trial from the day it pays, in its own time zone',
    async () => {
      const made = await world({ ...CM_BOOK, trialDays: 0 });
      const issued = await made.issue();
      expect(issued.charge).toMatchObject({
        kind: 'first',
        expiresAt: '2026-03-22T09:00:00.000Z',
      });
      // 23:30 UTC on 16 March is 00:30 on the 17th in Douala.
      const confirmed = await made.pay(
        issued.charge.id,
        '23000',
        '2026-03-16T23:30:00.000Z',
      );
      expect(confirmed.subscription.subscription).toMatchObject({
        anchorDay: 17,
        period: {
          startsAt: '2026-03-16T23:30:00.000Z',
          endsAt: '2026-04-16T23:30:00.000Z',
        },
      });
    },
  );
});

describe('a payment that does not settle its charge', () => {
  it.failing(
    'becomes credit when it is not the exact amount, and the charge can still be paid',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      const short = await made.pay(
        charge.id,
        '20000',
        '2026-03-25T12:00:00.000Z',
      );
      expect(short.record).toMatchObject({
        outcome: 'credited',
        reason: 'amount_mismatch',
      });
      expect(short.subscription.subscription.period).toBeNull();
      const after = await made.account();
      expect(after.credit).toEqual({ XAF: '20000' });
      expect(after.openCharge?.charge).toEqual(charge);
      expect(after.creditEntries).toEqual([
        expect.objectContaining({
          currency: 'XAF',
          amount: '20000',
          reason: 'payment_credited',
          chargeId: charge.id,
          paymentId: 'pay-1',
        }),
      ]);
      expect(made.claims.written).toEqual([]);
      // Paid in full afterwards: the charge is paid as issued, and the credit stays for the next one.
      expect(
        (
          await made.pay(
            charge.id,
            '23000',
            '2026-03-26T12:00:00.000Z',
            'pay-2',
          )
        ).record.outcome,
      ).toBe('paid');
      expect((await made.account()).credit).toEqual({ XAF: '20000' });
    },
  );

  it.failing(
    'becomes credit when it is received after the charge expired',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      made.clock.set('2026-04-25T09:00:00.000Z');
      const late = await made.pay(
        charge.id,
        '23000',
        '2026-04-25T08:00:00.000Z',
      );
      expect(late.record).toMatchObject({
        outcome: 'credited',
        reason: 'expired',
      });
      const after = await made.account();
      expect(after.credit).toEqual({ XAF: '23000' });
      expect(after.openCharge).toBeNull();
      expect(after.charges[0]?.charge.status).toBe('EXPIRED');
      expect(after.subscription?.subscription.period).toBeNull();
    },
  );

  it.failing(
    'becomes credit when the charge was paid already: nothing is paid twice',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      await made.pay(charge.id, '23000', '2026-03-25T12:00:00.000Z');
      const second = await made.pay(
        charge.id,
        '23000',
        '2026-03-25T12:05:00.000Z',
        'pay-2',
      );
      expect(second.record).toMatchObject({
        outcome: 'credited',
        reason: 'not_open',
      });
      expect((await made.account()).credit).toEqual({ XAF: '23000' });
      expect(made.claims.written).toHaveLength(1);
    },
  );

  it.failing(
    'is refused when it is not a payment for this business at all',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      expect(
        await errorOf(() =>
          made.pay(id(0xdead), '23000', '2026-03-25T12:00:00.000Z'),
        ),
      ).toBe(CHARGING_ERRORS.CHARGE_NOT_FOUND);
      expect(
        await errorOf(() =>
          made.pay(
            charge.id,
            '23000.00',
            '2026-03-25T12:00:00.000Z',
            'pay-1',
            'AED',
          ),
        ),
      ).toBe('BILLING_FIELD_INVALID currency');
      expect(
        await errorOf(() =>
          made.pay(charge.id, '0', '2026-03-25T12:00:00.000Z'),
        ),
      ).toBe('BILLING_FIELD_INVALID amount');
      expect((await made.account()).credit).toEqual({});
    },
  );
});

describe('a late payment for a charge that had used credit', () => {
  it.failing(
    'gives back the credit and the payment, each on its own line',
    async () => {
      const made = await world();
      const first = await made.issue();
      await made.pay(first.charge.id, '5000', '2026-03-25T12:00:00.000Z');
      made.clock.set('2026-04-25T09:00:00.000Z');
      // The first charge has expired: this one uses the 5 000 of credit.
      const restart = await made.issue();
      expect(restart.charge).toMatchObject({
        creditApplied: '5000',
        due: '18000',
        expiresAt: '2026-05-02T09:00:00.000Z',
      });
      made.clock.set('2026-05-03T09:00:00.000Z');
      const late = await made.pay(
        restart.charge.id,
        '18000',
        '2026-05-03T08:00:00.000Z',
        'pay-2',
      );
      expect(late.record).toMatchObject({
        outcome: 'credited',
        reason: 'expired',
      });
      const after = await made.account();
      expect(after.credit).toEqual({ XAF: '23000' });
      expect(
        after.creditEntries.map((entry) => [
          entry.reason,
          entry.amount,
          entry.paymentId,
        ]),
      ).toEqual([
        ['payment_credited', '5000', 'pay-1'],
        ['credit_applied', '-5000', null],
        ['credit_returned', '5000', null],
        ['payment_credited', '18000', 'pay-2'],
      ]);
      expect(after.charges.map((each) => each.charge.status)).toEqual([
        'EXPIRED',
        'EXPIRED',
      ]);
      expect(made.claims.written).toEqual([]);
    },
  );
});

describe('what was asked after the charge was issued', () => {
  it.failing(
    'keeps a removal pending when the product is on the charge',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      await made.change({
        pending: {
          removeProducts: ['inventory'],
          cycle: null,
          priceBook: null,
        },
      });
      const confirmed = await made.pay(
        charge.id,
        '23000',
        '2026-03-25T12:00:00.000Z',
      );
      expect(confirmed.subscription.subscription).toMatchObject({
        products: ['sales', 'inventory'],
        pending: {
          removeProducts: ['inventory'],
          cycle: null,
          priceBook: null,
        },
      });
      expect(made.claims.written[0]?.items.map((item) => item.product)).toEqual(
        ['core', 'sales', 'inventory'],
      );
    },
  );

  it.failing('keeps a move to new prices pending', async () => {
    const made = await world();
    await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });
    const { charge } = await made.issue();
    const move = {
      id: 'book-cm-2',
      version: 2,
      from: '2026-04-01T00:00:00.000Z',
    };
    await made.change({
      pending: { removeProducts: [], cycle: null, priceBook: move },
    });
    const confirmed = await made.pay(
      charge.id,
      '23000',
      '2026-03-25T12:00:00.000Z',
    );
    expect(confirmed.subscription.subscription).toMatchObject({
      priceBookId: 'book-cm-1',
      priceBookVersion: 1,
      pending: { priceBook: move },
    });
  });

  it.failing(
    'a move that was due when it was issued is on the charge, and is done',
    async () => {
      const made = await world();
      await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });
      // The move starts before the first period does, on 14 April.
      await made.change({
        pending: {
          removeProducts: [],
          cycle: null,
          priceBook: {
            id: 'book-cm-2',
            version: 2,
            from: '2026-04-01T00:00:00.000Z',
          },
        },
      });
      const issued = await made.issue();
      expect(issued.charge.amount).toBe('25000');
      expect(issued.terms).toMatchObject({
        priceBookId: 'book-cm-2',
        priceBookVersion: 2,
      });
      const confirmed = await made.pay(
        issued.charge.id,
        '25000',
        '2026-03-25T12:00:00.000Z',
      );
      expect(confirmed.subscription.subscription).toMatchObject({
        priceBookId: 'book-cm-2',
        priceBookVersion: 2,
        pending: { priceBook: null },
      });
    },
  );

  it.failing(
    'a cancellation does not stop a charge that is paid: paying continues',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      await made.change({ cancelled: true });
      const confirmed = await made.pay(
        charge.id,
        '23000',
        '2026-03-25T12:00:00.000Z',
      );
      expect(confirmed.record.outcome).toBe('paid');
      expect(confirmed.subscription.subscription).toMatchObject({
        cancelled: false,
        period: { startsAt: TRIAL_END, endsAt: '2026-05-14T09:00:00.000Z' },
      });
    },
  );
});

describe('a switch of cycle asked before the charge was issued', () => {
  it.failing('is on the charge, and is done when it is paid', async () => {
    const made = await world();
    await made.change({
      pending: { removeProducts: [], cycle: 'yearly', priceBook: null },
    });
    const issued = await made.issue();
    // A year is charged as 10 months: 23 000 x 10.
    expect(issued.charge.amount).toBe('230000');
    expect(issued.terms.cycle).toBe('yearly');
    const confirmed = await made.pay(
      issued.charge.id,
      '230000',
      '2026-03-25T12:00:00.000Z',
    );
    expect(confirmed.subscription.subscription).toMatchObject({
      cycle: 'yearly',
      period: { startsAt: TRIAL_END, endsAt: '2027-04-14T09:00:00.000Z' },
      pending: { removeProducts: [], cycle: null, priceBook: null },
    });
  });
});

describe('a business with prices of its own', () => {
  it.failing('is charged from them when it starts again', async () => {
    const made = await world();
    await made.billing.publishPriceBook({
      staff: pricing,
      book: {
        ...CM_BOOK_V2,
        id: 'book-cm-shop',
        version: 1,
        tenantId: SHOP.tenantId,
      },
    });
    made.clock.set('2026-04-25T09:00:00.000Z');
    const restart = await made.issue();
    expect(restart.charge).toMatchObject({ kind: 'restart', amount: '25000' });
    expect(restart.terms.priceBookId).toBe('book-cm-shop');
  });
});

describe('coming back after the grace', () => {
  it.failing(
    'is a new start at today’s prices, and uses the credit first',
    async () => {
      const made = await world();
      const first = await made.issue();
      await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });
      made.clock.set('2026-04-25T09:00:00.000Z');
      await made.pay(first.charge.id, '23000', '2026-04-25T08:00:00.000Z');
      // The late payment is credit. Sales is 12 000 in the current book: 25 000.
      const restart = await made.issue();
      expect(restart.charge).toMatchObject({
        kind: 'restart',
        amount: '25000',
        creditApplied: '23000',
        due: '2000',
        status: 'OPEN',
        expiresAt: '2026-05-02T09:00:00.000Z',
      });
      expect(restart.terms).toMatchObject({
        priceBookId: 'book-cm-2',
        priceBookVersion: 2,
      });
      expect((await made.account()).credit).toEqual({});
      const confirmed = await made.pay(
        restart.charge.id,
        '2000',
        '2026-04-26T10:00:00.000Z',
        'pay-2',
      );
      expect(confirmed.subscription.subscription).toMatchObject({
        priceBookId: 'book-cm-2',
        priceBookVersion: 2,
        anchorDay: 26,
        period: {
          startsAt: '2026-04-26T10:00:00.000Z',
          endsAt: '2026-05-26T10:00:00.000Z',
        },
      });
    },
  );

  it.failing(
    'is paid at once when credit covers it, and gives its period from then',
    async () => {
      const made = await world();
      const first = await made.issue();
      made.clock.set('2026-04-25T09:00:00.000Z');
      await made.pay(first.charge.id, '23000', '2026-04-25T08:00:00.000Z');
      const restart = await made.issue();
      expect(restart.charge).toMatchObject({
        kind: 'restart',
        due: '0',
        status: 'PAID',
        paidAt: '2026-04-25T09:00:00.000Z',
      });
      const after = await made.account();
      expect(after.credit).toEqual({});
      expect(after.subscription?.subscription).toMatchObject({
        anchorDay: 25,
        period: {
          startsAt: '2026-04-25T09:00:00.000Z',
          endsAt: '2026-05-25T09:00:00.000Z',
        },
      });
      expect(made.claims.written).toHaveLength(1);
      expect(
        after.creditEntries.map((entry) => [entry.reason, entry.amount]),
      ).toEqual([
        ['payment_credited', '23000'],
        ['credit_applied', '-23000'],
      ]);
    },
  );
});

describe('a charge whose time has passed', () => {
  it.failing(
    'is expired by the sweep, and gives back the credit it had used',
    async () => {
      const made = await world();
      const first = await made.issue();
      await made.pay(first.charge.id, '5000', '2026-03-25T12:00:00.000Z');
      expect(await made.charging.sweepCharges({ scope: SHOP })).toBeNull();
      made.clock.set('2026-04-25T09:00:00.000Z');
      expect(
        (await made.charging.sweepCharges({ scope: SHOP }))?.charge,
      ).toMatchObject({ id: first.charge.id, status: 'EXPIRED' });
      // It had used no credit: the 5 000 are still there.
      expect((await made.account()).credit).toEqual({ XAF: '5000' });

      const restart = await made.issue();
      expect(restart.charge).toMatchObject({
        creditApplied: '5000',
        due: '18000',
      });
      expect((await made.account()).credit).toEqual({});
      made.clock.set('2026-05-05T09:00:00.000Z');
      expect(
        (await made.charging.sweepCharges({ scope: SHOP }))?.charge.id,
      ).toBe(restart.charge.id);
      const after = await made.account();
      expect(after.credit).toEqual({ XAF: '5000' });
      expect(
        after.creditEntries.map((entry) => [entry.reason, entry.amount]),
      ).toEqual([
        ['payment_credited', '5000'],
        ['credit_applied', '-5000'],
        ['credit_returned', '5000'],
      ]);
      expect(await made.charging.sweepCharges({ scope: SHOP })).toBeNull();
    },
  );

  it.failing(
    'is expired when a new one is asked for, which is then issued',
    async () => {
      const made = await world();
      const first = await made.issue();
      made.clock.set('2026-04-25T09:00:00.000Z');
      const restart = await made.issue();
      expect(restart.charge.id).not.toBe(first.charge.id);
      expect(restart.charge.kind).toBe('restart');
      expect(
        (await made.account()).charges.map((each) => each.charge.status),
      ).toEqual(['OPEN', 'EXPIRED']);
    },
  );
});

describe('when writing what a payment gives fails', () => {
  it.failing(
    'keeps nothing, so the confirmation can be sent again',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      made.claims.failNext();
      expect(
        await errorOf(() =>
          made.pay(charge.id, '23000', '2026-03-25T12:00:00.000Z'),
        ),
      ).toBe('TEST_CLAIMS_FAILED');
      const between = await made.account();
      expect(between.openCharge?.charge).toEqual(charge);
      expect(between.subscription?.subscription.period).toBeNull();
      expect(between.subscription?.version).toBe(1);
      // Sent again, it is a first confirmation, not a replay.
      const again = await made.pay(
        charge.id,
        '23000',
        '2026-03-25T12:00:00.000Z',
      );
      expect(again).toMatchObject({
        replayed: false,
        record: { outcome: 'paid' },
      });
      expect(made.claims.written).toHaveLength(1);
    },
  );
});

describe('what a business owes and has', () => {
  it.failing('is for whoever may see billing', async () => {
    const made = await world();
    expect(
      await made.charging.getAccount({ scope: SHOP, actor: accountant }),
    ).toMatchObject({
      subscription: { trialEndsAt: TRIAL_END },
      openCharge: null,
      credit: {},
      charges: [],
      creditEntries: [],
    });
    expect(
      await errorOf(() =>
        made.charging.getAccount({ scope: SHOP, actor: cashier }),
      ),
    ).toBe('BILLING_ACCESS_DENIED');
  });

  it.failing(
    'records each charge and each payment, with who and why',
    async () => {
      const made = await world();
      const { charge } = await made.issue();
      await made.pay(charge.id, '20000', '2026-03-25T12:00:00.000Z');
      expect(made.audit.events).toEqual([
        {
          scope: SHOP,
          actorId: null,
          action: 'create',
          entityType: 'core.charge',
          entityId: charge.id,
          details: { kind: 'renewal', collection: 'manual', status: 'OPEN' },
        },
        {
          scope: SHOP,
          actorId: null,
          action: 'create',
          entityType: 'core.payment',
          entityId: 'pay-1',
          details: {
            chargeId: charge.id,
            outcome: 'credited',
            reason: 'amount_mismatch',
          },
        },
      ]);
    },
  );
});
