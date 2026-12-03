import type { ProductKey } from '@hk/contracts/product-manifest';
import {
  CM_BOOK,
  CM_BOOK_V2,
  SUBSCRIPTION_ERRORS,
} from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { BILLING_STAFF_PERMISSIONS, createBilling } from './billing';
import { CHANGE_ERRORS, CHANGE_USE_CASES, createChanges } from './changes';
import { createCharging } from './charging';
import { additionChargeConformance } from './conformance';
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
 * ⚑ Money path: billing's use cases, part 3 (ADR 0051): changing a
 * subscription. The use-case tests were written before the code, against
 * the contract in changes.ts and the additions to the one in charging.ts.
 * Each is marked `it.failing` until the implementation PR, which turns it
 * into `it` and changes nothing else here.
 *
 * The storage test at the top is not: it tests the in-memory storage this
 * file uses, which exists already.
 *
 * The business is in Douala (UTC+1), with Sales: 15 000 francs a month
 * (5 000 base, 10 000 Sales). Inventory is 8 000 more, Purchases 6 000.
 * It starts on 15 March at 09:00 UTC with a 30-day trial, to 14 April.
 * Once it has paid, its period runs from 14 April to 14 May at 09:00 UTC:
 * 30 days. The grace is 7 days, and a renewal is issued from 7 days
 * before. Every price, id and name is invented.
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
const PERIOD = {
  startsAt: '2026-04-14T09:00:00.000Z',
  endsAt: '2026-05-14T09:00:00.000Z',
};
const SUBSCRIPTION_ID = '00000009-0000-7000-8000-000000000001';

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['billing:view'],
};
const pricing: StaffActor = {
  staffId: id(0x5a1),
  permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
};
const support: StaffActor = { staffId: id(0x5a2), permissions: [] };

/** A business with a subscription on trial, and nothing charged yet. */
const world = async (
  options: {
    products?: readonly ProductKey[];
    trialFailsOn?: string;
  } = {},
) => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock(START);
  const audit = createRecordingBillingAudit();
  const usage = createFixedUsage();
  const claims = createRecordingClaims();
  const policy = createFixedBillingPolicy();
  const profiles = createFixedBusinessProfiles(
    {
      [`${SHOP.tenantId}/${SHOP.businessId}`]: {
        country: COUNTRY,
        timeZone: 'Africa/Douala',
      },
    },
    { [COUNTRY]: ['XAF'] },
  );
  const trials = createFakeTrialStarter(
    clock,
    options.trialFailsOn ? { failOn: options.trialFailsOn } : {},
  );
  const billing = createBilling({
    ...store,
    profiles,
    usage,
    trials,
    clock,
    newId: sequentialIds(0x9),
  });
  const charging = createCharging({
    ...store,
    claims,
    profiles,
    usage,
    policy,
    clock,
    newId: sequentialIds(0xc),
  });
  const changes = createChanges({
    ...store,
    claims,
    usage,
    trials,
    policy,
    charging,
    clock,
    newId: sequentialIds(0xd),
    audit,
  });
  await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
  await billing.startSubscription({
    scope: SHOP,
    actor: owner,
    products: options.products ?? ['sales'],
    cycle: 'monthly',
  });

  const issue = () => charging.issuePeriodCharge({ scope: SHOP });
  const pay = (
    chargeId: string,
    amount: string,
    receivedAt: string,
    paymentId: string,
  ) =>
    charging.confirmPayment({
      scope: SHOP,
      chargeId,
      paymentId,
      amount,
      currency: 'XAF',
      receivedAt,
    });
  const account = () => charging.getAccount({ scope: SHOP, actor: owner });
  /** Pays the first period: 14 April to 14 May. */
  const payFirstPeriod = async () => {
    const first = await issue();
    await pay(
      first.charge.id,
      first.charge.due,
      '2026-03-25T12:00:00.000Z',
      'pay-first',
    );
    return first;
  };
  const add = (...products: ProductKey[]) =>
    changes.addProducts({ scope: SHOP, actor: owner, products });
  return {
    store,
    clock,
    audit,
    usage,
    claims,
    trials,
    billing,
    charging,
    changes,
    issue,
    pay,
    account,
    payFirstPeriod,
    add,
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

const statuses = async (made: Awaited<ReturnType<typeof world>>) =>
  (await made.account()).charges.map(
    (each) => `${each.charge.kind} ${each.charge.status}`,
  );

describe('the in-memory storage', () => {
  for (const testCase of additionChargeConformance) {
    it(testCase.name, () => testCase.run(createInMemoryBillingStore()));
  }
});

describe('the use cases that change a subscription', () => {
  it('all need the server', () => {
    expect(
      Object.values(CHANGE_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('adding a product during the trial', () => {
  it.failing(
    'gives it at once, with a trial for the days the trial has left',
    async () => {
      const made = await world();
      // 24 days and 23 hours of the trial are left: counted up, 25.
      made.clock.set('2026-03-20T10:00:00.000Z');
      const change = await made.add('inventory');
      expect(change.subscription).toMatchObject({
        subscription: { products: ['sales', 'inventory'], period: null },
        version: 2,
      });
      expect(change.addition).toBeNull();
      expect(change.periodCharge).toBeNull();
      expect(made.trials.asked).toEqual([
        { product: 'core', days: 30, included: { users: 2, branches: 1 } },
        { product: 'sales', days: 30, included: {} },
        { product: 'inventory', days: 25, included: { warehouses: 1 } },
      ]);
      expect((await made.account()).charges).toEqual([]);
    },
  );

  it.failing('replaces the charge that was open', async () => {
    const made = await world();
    const old = await made.issue();
    expect(old.charge.amount).toBe('15000');
    made.clock.set('2026-03-22T09:00:00.000Z');
    const change = await made.add('inventory');
    expect(change.periodCharge?.charge).toMatchObject({
      kind: 'renewal',
      amount: '23000',
      status: 'OPEN',
      collection: 'manual',
      issuedAt: '2026-03-22T09:00:00.000Z',
    });
    expect(change.periodCharge?.terms.products).toEqual(['sales', 'inventory']);
    const after = await made.account();
    expect(after.openCharge).toEqual(change.periodCharge);
    expect(await statuses(made)).toEqual(['renewal OPEN', 'renewal CANCELLED']);
    // A payment on its way for the old charge is not lost: it is credit.
    const late = await made.pay(
      old.charge.id,
      '15000',
      '2026-03-22T10:00:00.000Z',
      'pay-old',
    );
    expect(late.record).toMatchObject({
      outcome: 'credited',
      reason: 'not_open',
    });
  });

  it.failing(
    'changes nothing when its trial cannot start: the old charge stays open',
    async () => {
      const made = await world({ trialFailsOn: 'inventory' });
      const old = await made.issue();
      expect(await errorOf(() => made.add('inventory'))).toBe(
        'TEST_TRIAL_FAILED',
      );
      const after = await made.account();
      expect(after.subscription).toMatchObject({
        subscription: { products: ['sales'] },
        version: 1,
      });
      expect(after.openCharge).toEqual(old);
    },
  );
});

describe('adding a product while a paid period runs', () => {
  it.failing(
    'issues a charge for the days left, and gives nothing until it is paid',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      // 15 of the period's 30 days are left: 8 000 x 15 / 30.
      made.clock.set('2026-04-29T09:00:00.000Z');
      const change = await made.add('inventory');
      expect(change.addition?.charge).toEqual({
        id: '0000000d-0000-7000-8000-000000000001',
        kind: 'addition',
        currency: 'XAF',
        amount: '4000',
        creditApplied: '0',
        due: '4000',
        status: 'OPEN',
        collection: 'manual',
        issuedAt: '2026-04-29T09:00:00.000Z',
        // Until the period it adds to ends.
        expiresAt: PERIOD.endsAt,
        paidAt: null,
      });
      expect(change.addition?.terms).toMatchObject({
        priceBookId: 'book-cm-1',
        priceBookVersion: 1,
        products: ['sales', 'inventory'],
        cycle: 'monthly',
        quote: { total: '23000' },
      });
      expect(change.periodCharge).toBeNull();
      expect(change.subscription.subscription.products).toEqual(['sales']);
      const after = await made.account();
      expect(after.openAddition).toEqual(change.addition);
      expect(after.openCharge).toBeNull();
      // No trial of it, and no access yet.
      expect(made.trials.asked.map((asked) => asked.product)).toEqual([
        'core',
        'sales',
      ]);
      expect(made.claims.written).toHaveLength(1);
    },
  );

  it.failing('does not charge a part of a day', async () => {
    const made = await world();
    await made.payFirstPeriod();
    // 14 days and 23 hours are left: 8 000 x 14 / 30, rounded down.
    made.clock.set('2026-04-29T10:00:00.000Z');
    expect((await made.add('inventory')).addition?.charge.amount).toBe('3733');
  });

  it.failing('records who starts the payment', async () => {
    const made = await world();
    await made.payFirstPeriod();
    made.clock.set('2026-04-29T09:00:00.000Z');
    const change = await made.changes.addProducts({
      scope: SHOP,
      actor: owner,
      products: ['inventory'],
      collection: 'automatic',
    });
    expect(change.addition?.charge.collection).toBe('automatic');
  });

  it.failing(
    'does not charge for using more: that is on the next renewal',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      // 2 users are included: 3 more would be 4 500 a month.
      made.usage.set({ users: 5 });
      expect((await made.add('inventory')).addition?.charge.amount).toBe(
        '4000',
      );
    },
  );

  it.failing(
    'gives the product for the rest of the period when the charge is paid',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      const { addition } = await made.add('inventory');
      const confirmed = await made.pay(
        addition?.charge.id ?? '',
        '4000',
        '2026-04-30T12:00:00.000Z',
        'pay-2',
      );
      expect(confirmed.record).toMatchObject({ outcome: 'paid', reason: null });
      expect(confirmed.subscription.subscription).toMatchObject({
        products: ['sales', 'inventory'],
        // The period does not move.
        period: PERIOD,
        anchorDay: 14,
        cycle: 'monthly',
      });
      expect(made.claims.written).toHaveLength(2);
      expect(made.claims.written[1]).toEqual({
        scope: SHOP,
        items: [
          { product: 'core', included: { users: 2, branches: 1 }, ...PERIOD },
          { product: 'sales', included: {}, ...PERIOD },
          { product: 'inventory', included: { warehouses: 1 }, ...PERIOD },
        ],
      });
      const after = await made.account();
      expect(after.openAddition).toBeNull();
      expect(after.credit).toEqual({});
      // Confirmed again, it does nothing.
      const again = await made.pay(
        addition?.charge.id ?? '',
        '4000',
        '2026-04-30T12:00:00.000Z',
        'pay-2',
      );
      expect(again.replayed).toBe(true);
      expect(made.claims.written).toHaveLength(2);
    },
  );

  it.failing(
    'gives nothing for a payment received when the period has ended: it is credit',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      const { addition } = await made.add('inventory');
      made.clock.set('2026-05-14T10:00:00.000Z');
      const late = await made.pay(
        addition?.charge.id ?? '',
        '4000',
        PERIOD.endsAt,
        'pay-2',
      );
      expect(late.record).toMatchObject({
        outcome: 'credited',
        reason: 'expired',
      });
      expect(late.subscription.subscription.products).toEqual(['sales']);
      expect((await made.account()).credit).toEqual({ XAF: '4000' });
      expect(made.claims.written).toHaveLength(1);
    },
  );

  it.failing(
    'is paid at once when credit covers it, and gives the product at once',
    async () => {
      const made = await world();
      const first = await made.payFirstPeriod();
      // Paid a second time by mistake: 15 000 of credit.
      await made.pay(
        first.charge.id,
        '15000',
        '2026-03-25T12:05:00.000Z',
        'pay-twice',
      );
      made.clock.set('2026-04-29T09:00:00.000Z');
      const change = await made.add('inventory');
      expect(change.addition?.charge).toMatchObject({
        amount: '4000',
        creditApplied: '4000',
        due: '0',
        status: 'PAID',
        paidAt: '2026-04-29T09:00:00.000Z',
      });
      expect(change.subscription.subscription).toMatchObject({
        products: ['sales', 'inventory'],
        period: PERIOD,
      });
      const after = await made.account();
      expect(after.credit).toEqual({ XAF: '11000' });
      expect(after.openAddition).toBeNull();
      expect(made.claims.written[1]?.items.map((item) => item.product)).toEqual(
        ['core', 'sales', 'inventory'],
      );
    },
  );

  it.failing(
    'replaces an addition that was open with one for both',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      const first = await made.add('inventory');
      // 10 days are left. Inventory and Purchases: 14 000 x 10 / 30.
      made.clock.set('2026-05-04T09:00:00.000Z');
      const second = await made.add('purchases');
      expect(second.addition?.charge).toMatchObject({
        kind: 'addition',
        amount: '4666',
        status: 'OPEN',
      });
      expect(second.addition?.terms.products).toEqual([
        'sales',
        'purchases',
        'inventory',
      ]);
      expect(await statuses(made)).toEqual([
        'addition OPEN',
        'addition CANCELLED',
        'renewal PAID',
      ]);
      expect((await made.account()).openAddition?.charge.id).not.toBe(
        first.addition?.charge.id,
      );
    },
  );

  it.failing(
    'replaces the renewal that was open, once the addition is paid',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-05-08T09:00:00.000Z');
      const renewal = await made.charging.issuePeriodCharge({
        scope: SHOP,
        collection: 'automatic',
      });
      expect(renewal.charge).toMatchObject({
        kind: 'renewal',
        amount: '15000',
      });
      // An hour later, 5 whole days are left: 8 000 x 5 / 30, rounded down.
      made.clock.set('2026-05-08T10:00:00.000Z');
      const change = await made.add('inventory');
      expect(change.addition?.charge.amount).toBe('1333');
      // Not paid yet: the renewal is still for Sales alone.
      expect(change.periodCharge).toBeNull();
      expect((await made.account()).openCharge).toEqual(renewal);

      made.clock.set('2026-05-08T11:00:00.000Z');
      await made.pay(
        change.addition?.charge.id ?? '',
        '1333',
        '2026-05-08T10:30:00.000Z',
        'pay-2',
      );
      const after = await made.account();
      expect(after.openCharge?.charge).toMatchObject({
        kind: 'renewal',
        amount: '23000',
        status: 'OPEN',
        // As the one it replaces.
        collection: 'automatic',
      });
      expect(after.openCharge?.terms.products).toEqual(['sales', 'inventory']);
      expect(after.openCharge?.charge.id).not.toBe(renewal.charge.id);
      expect(await statuses(made)).toEqual([
        'renewal OPEN',
        'addition PAID',
        'renewal CANCELLED',
        'renewal PAID',
      ]);
    },
  );
});

describe('an addition that credit covers while a renewal is open', () => {
  it.failing('is given at once, and the renewal is replaced', async () => {
    const made = await world();
    await made.payFirstPeriod();
    made.clock.set('2026-05-08T09:00:00.000Z');
    const renewal = await made.issue();
    // Not the amount due: 2 000 of credit.
    await made.pay(renewal.charge.id, '2000', '2026-05-08T09:30:00.000Z', 'p');
    // 5 whole days are left: 8 000 x 5 / 30, rounded down, is 1 333.
    made.clock.set('2026-05-08T10:00:00.000Z');
    const change = await made.add('inventory');
    expect(change.addition?.charge).toMatchObject({
      amount: '1333',
      creditApplied: '1333',
      status: 'PAID',
    });
    expect(change.subscription.subscription.products).toEqual([
      'sales',
      'inventory',
    ]);
    // The new renewal is for both, and uses the 667 that are left.
    expect(change.periodCharge?.charge).toMatchObject({
      kind: 'renewal',
      amount: '23000',
      creditApplied: '667',
      due: '22333',
      status: 'OPEN',
    });
    expect(change.periodCharge?.charge.id).not.toBe(renewal.charge.id);
    expect((await made.account()).credit).toEqual({});
  });
});

describe('adding back a product that was to be removed', () => {
  it.failing('costs nothing and is done at once', async () => {
    const made = await world({ products: ['sales', 'inventory'] });
    await made.payFirstPeriod();
    made.clock.set('2026-04-29T09:00:00.000Z');
    await made.changes.removeProducts({
      scope: SHOP,
      actor: owner,
      products: ['inventory'],
    });
    const change = await made.add('inventory');
    expect(change.addition).toBeNull();
    expect(change.subscription.subscription).toMatchObject({
      products: ['sales', 'inventory'],
      pending: { removeProducts: [] },
      period: PERIOD,
    });
    expect((await made.account()).openAddition).toBeNull();
    // What it has is written again, for the same period.
    expect(made.claims.written).toHaveLength(2);
    expect(made.claims.written[1]).toEqual(made.claims.written[0]);
  });

  it.failing(
    'with a new product: it is kept at once, and the new one is charged',
    async () => {
      const made = await world({ products: ['sales', 'inventory'] });
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      await made.changes.removeProducts({
        scope: SHOP,
        actor: owner,
        products: ['inventory'],
      });
      // 15 of 30 days are left. Purchases is 6 000 a month: 3 000.
      const change = await made.add('purchases', 'inventory');
      expect(change.addition?.charge).toMatchObject({
        amount: '3000',
        status: 'OPEN',
      });
      expect(change.addition?.terms.products).toEqual([
        'sales',
        'purchases',
        'inventory',
      ]);
      expect(change.subscription.subscription).toMatchObject({
        products: ['sales', 'inventory'],
        pending: { removeProducts: [] },
      });
    },
  );
});

describe('an addition that is open beside a period’s charge', () => {
  it.failing(
    'does not stand in for the renewal, and is expired by the sweep',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      const { addition } = await made.add('inventory');
      made.clock.set('2026-05-08T09:00:00.000Z');
      const renewal = await made.issue();
      expect(renewal.charge).toMatchObject({
        kind: 'renewal',
        amount: '15000',
      });
      expect((await made.account()).openAddition).toEqual(addition);
      // The period has ended: the addition can no longer be paid.
      made.clock.set(PERIOD.endsAt);
      expect(
        (await made.charging.sweepCharges({ scope: SHOP }))?.charge,
      ).toMatchObject({ id: addition?.charge.id, status: 'EXPIRED' });
      const after = await made.account();
      expect(after.openAddition).toBeNull();
      expect(after.openCharge).toEqual(renewal);
    },
  );
});

describe('adding a product when the period has ended', () => {
  it.failing(
    'puts it on the subscription for the next charge, with no trial',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-05-16T09:00:00.000Z');
      const change = await made.add('inventory');
      expect(change.addition).toBeNull();
      expect(change.subscription.subscription.products).toEqual([
        'sales',
        'inventory',
      ]);
      expect(made.trials.asked).toHaveLength(2);
      // Nothing is given for a period that has ended.
      expect(made.claims.written).toHaveLength(1);
      expect((await made.issue()).charge).toMatchObject({
        kind: 'renewal',
        amount: '23000',
      });
    },
  );
});

describe('adding a product that cannot be added', () => {
  it.failing('is refused, and nothing is charged', async () => {
    const made = await world();
    await made.payFirstPeriod();
    made.clock.set('2026-04-29T09:00:00.000Z');
    expect(await errorOf(() => made.add('sales'))).toBe(
      SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
    );
    expect(
      await errorOf(() =>
        made.changes.addProducts({
          scope: SHOP,
          actor: accountant,
          products: ['inventory'],
        }),
      ),
    ).toBe(CHANGE_ERRORS.ACCESS_DENIED);
    expect(
      await errorOf(() =>
        made.changes.addProducts({
          scope: ELSEWHERE,
          actor: owner,
          products: ['inventory'],
        }),
      ),
    ).toBe(CHANGE_ERRORS.SUBSCRIPTION_NOT_FOUND);
    expect((await made.account()).openAddition).toBeNull();
  });
});

describe('removing a product', () => {
  it.failing(
    'keeps it until the period ends, and replaces the open charge',
    async () => {
      const made = await world({ products: ['sales', 'inventory'] });
      const old = await made.issue();
      expect(old.charge.amount).toBe('23000');
      made.clock.set('2026-03-22T09:00:00.000Z');
      const change = await made.changes.removeProducts({
        scope: SHOP,
        actor: owner,
        products: ['inventory'],
      });
      expect(change.subscription.subscription).toMatchObject({
        products: ['sales', 'inventory'],
        pending: { removeProducts: ['inventory'] },
      });
      expect(change.addition).toBeNull();
      expect(change.periodCharge?.charge.amount).toBe('15000');
      expect(change.periodCharge?.terms.products).toEqual(['sales']);
      expect(await statuses(made)).toEqual([
        'renewal OPEN',
        'renewal CANCELLED',
      ]);
    },
  );

  it.failing('is refused when it cannot be removed', async () => {
    const made = await world({ products: ['sales', 'inventory'] });
    const remove = (actor: Actor, ...products: ProductKey[]) =>
      errorOf(() =>
        made.changes.removeProducts({ scope: SHOP, actor, products }),
      );
    // Inventory needs Sales.
    expect(await remove(owner, 'sales')).toBe(
      SUBSCRIPTION_ERRORS.PRODUCT_REQUIRED,
    );
    expect(await remove(owner, 'pos')).toBe(
      SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
    );
    expect(await remove(accountant, 'inventory')).toBe(
      CHANGE_ERRORS.ACCESS_DENIED,
    );
    expect(
      (await made.account()).subscription?.subscription.pending.removeProducts,
    ).toEqual([]);
  });
});

describe('switching between monthly and yearly', () => {
  it.failing('waits for the next period when no charge is open', async () => {
    const made = await world();
    const change = await made.changes.switchCycle({
      scope: SHOP,
      actor: owner,
      cycle: 'yearly',
    });
    expect(change.subscription.subscription).toMatchObject({
      cycle: 'monthly',
      pending: { cycle: 'yearly' },
    });
    expect(change.periodCharge).toBeNull();
    expect(
      await errorOf(() =>
        made.changes.switchCycle({
          scope: SHOP,
          actor: accountant,
          cycle: 'monthly',
        }),
      ),
    ).toBe(CHANGE_ERRORS.ACCESS_DENIED);
  });

  it.failing(
    'replaces the open charge, and leaves it when nothing changed',
    async () => {
      const made = await world();
      const old = await made.issue();
      const same = await made.changes.switchCycle({
        scope: SHOP,
        actor: owner,
        cycle: 'monthly',
      });
      expect(same.periodCharge).toBeNull();
      expect((await made.account()).openCharge).toEqual(old);
      // A year is charged as 10 months: 15 000 x 10.
      const change = await made.changes.switchCycle({
        scope: SHOP,
        actor: owner,
        cycle: 'yearly',
      });
      expect(change.periodCharge?.charge.amount).toBe('150000');
      expect(change.periodCharge?.terms.cycle).toBe('yearly');
      expect(await statuses(made)).toHaveLength(2);
    },
  );

  it.failing('keeps who starts the payment on the new charge', async () => {
    const made = await world();
    await made.charging.issuePeriodCharge({
      scope: SHOP,
      collection: 'automatic',
    });
    const change = await made.changes.switchCycle({
      scope: SHOP,
      actor: owner,
      cycle: 'yearly',
    });
    expect(change.periodCharge?.charge.collection).toBe('automatic');
  });

  it.failing(
    'carries the credit from the charge it replaces to the new one',
    async () => {
      const made = await world();
      const old = await made.issue();
      await made.pay(old.charge.id, '5000', '2026-03-16T09:00:00.000Z', 'p-1');
      const yearly = await made.changes.switchCycle({
        scope: SHOP,
        actor: owner,
        cycle: 'yearly',
      });
      expect(yearly.periodCharge?.charge).toMatchObject({
        amount: '150000',
        creditApplied: '5000',
        due: '145000',
      });
      const monthly = await made.changes.switchCycle({
        scope: SHOP,
        actor: owner,
        cycle: 'monthly',
      });
      expect(monthly.periodCharge?.charge).toMatchObject({
        amount: '15000',
        creditApplied: '5000',
        due: '10000',
      });
      const after = await made.account();
      expect(after.credit).toEqual({});
      expect(
        after.creditEntries.map((entry) => [entry.reason, entry.amount]),
      ).toEqual([
        ['payment_credited', '5000'],
        ['credit_applied', '-5000'],
        ['credit_returned', '5000'],
        ['credit_applied', '-5000'],
      ]);
    },
  );
});

describe('cancelling', () => {
  it.failing(
    'cancels both open charges, and a payment for one becomes credit',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-04-29T09:00:00.000Z');
      await made.add('inventory');
      made.clock.set('2026-05-08T09:00:00.000Z');
      const renewal = await made.issue();
      const change = await made.changes.cancelSubscription({
        scope: SHOP,
        actor: owner,
      });
      expect(change.subscription.subscription).toMatchObject({
        cancelled: true,
        period: PERIOD,
        products: ['sales'],
      });
      expect(change.addition).toBeNull();
      expect(change.periodCharge).toBeNull();
      const after = await made.account();
      expect(after.openCharge).toBeNull();
      expect(after.openAddition).toBeNull();
      expect(await statuses(made)).toEqual([
        'renewal CANCELLED',
        'addition CANCELLED',
        'renewal PAID',
      ]);
      const paid = await made.pay(
        renewal.charge.id,
        '15000',
        '2026-05-08T12:00:00.000Z',
        'pay-2',
      );
      expect(paid.record).toMatchObject({
        outcome: 'credited',
        reason: 'not_open',
      });
      expect(paid.subscription.subscription.cancelled).toBe(true);
    },
  );

  it.failing('gives back the credit a cancelled charge had used', async () => {
    const made = await world();
    const old = await made.issue();
    await made.pay(old.charge.id, '5000', '2026-03-16T09:00:00.000Z', 'p-1');
    // Replaced, so that the open charge has used the 5 000.
    await made.changes.switchCycle({
      scope: SHOP,
      actor: owner,
      cycle: 'yearly',
    });
    expect((await made.account()).credit).toEqual({});
    await made.changes.cancelSubscription({ scope: SHOP, actor: owner });
    expect((await made.account()).credit).toEqual({ XAF: '5000' });
  });

  it.failing('twice changes nothing, and is the owner’s to do', async () => {
    const made = await world();
    const first = await made.changes.cancelSubscription({
      scope: SHOP,
      actor: owner,
    });
    const second = await made.changes.cancelSubscription({
      scope: SHOP,
      actor: owner,
    });
    expect(second.subscription).toEqual(first.subscription);
    expect(
      await errorOf(() =>
        made.changes.cancelSubscription({ scope: SHOP, actor: accountant }),
      ),
    ).toBe(CHANGE_ERRORS.ACCESS_DENIED);
    // Nothing is added to what was cancelled.
    expect(await errorOf(() => made.add('inventory'))).toBe(
      SUBSCRIPTION_ERRORS.CANCELLED,
    );
  });
});

describe('resuming', () => {
  it.failing(
    'undoes the cancellation, and the next charge is issued when asked',
    async () => {
      const made = await world();
      await made.payFirstPeriod();
      made.clock.set('2026-05-08T09:00:00.000Z');
      await made.issue();
      await made.changes.cancelSubscription({ scope: SHOP, actor: owner });
      expect(await errorOf(() => made.issue())).toBe(
        SUBSCRIPTION_ERRORS.CANCELLED,
      );
      expect(
        await errorOf(() =>
          made.changes.resumeSubscription({ scope: SHOP, actor: accountant }),
        ),
      ).toBe(CHANGE_ERRORS.ACCESS_DENIED);
      const change = await made.changes.resumeSubscription({
        scope: SHOP,
        actor: owner,
      });
      expect(change.subscription.subscription.cancelled).toBe(false);
      expect(change.periodCharge).toBeNull();
      expect((await made.account()).openCharge).toBeNull();
      expect((await made.issue()).charge).toMatchObject({
        kind: 'renewal',
        amount: '15000',
        status: 'OPEN',
      });
    },
  );
});

describe('HK moving a business to new prices', () => {
  const FROM = '2026-05-01T00:00:00.000Z';

  it.failing(
    'waits for the renewal after its date, and replaces no charge',
    async () => {
      const made = await world();
      await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });
      const open = await made.issue();
      const change = await made.changes.movePrices({
        staff: pricing,
        scope: SHOP,
        priceBookId: 'book-cm-2',
        from: FROM,
      });
      expect(change.subscription.subscription).toMatchObject({
        priceBookId: 'book-cm-1',
        pending: { priceBook: { id: 'book-cm-2', version: 2, from: FROM } },
      });
      expect(change.periodCharge).toBeNull();
      expect((await made.account()).openCharge).toEqual(open);
    },
  );

  it.failing(
    'is refused without the permission, the book or the notice',
    async () => {
      const made = await world();
      await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });
      const move = (staff: StaffActor, priceBookId: string, from: string) =>
        errorOf(() =>
          made.changes.movePrices({ staff, scope: SHOP, priceBookId, from }),
        );
      expect(await move(support, 'book-cm-2', FROM)).toBe(
        CHANGE_ERRORS.ACCESS_DENIED,
      );
      expect(await move(pricing, 'book-cm-9', FROM)).toBe(
        CHANGE_ERRORS.PRICE_BOOK_NOT_FOUND,
      );
      // 30 days of notice from 15 March: not before 14 April.
      expect(await move(pricing, 'book-cm-2', '2026-04-01T00:00:00.000Z')).toBe(
        SUBSCRIPTION_ERRORS.NOTICE_TOO_SHORT,
      );
      expect(await move(pricing, 'book-cm-1', FROM)).toBe(
        SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      );
      expect(
        (await made.account()).subscription?.subscription.pending.priceBook,
      ).toBeNull();
    },
  );
});

describe('the record of each change', () => {
  it.failing('says who changed what, and never an amount', async () => {
    const made = await world();
    await made.add('inventory');
    await made.changes.switchCycle({
      scope: SHOP,
      actor: owner,
      cycle: 'yearly',
    });
    await made.changes.removeProducts({
      scope: SHOP,
      actor: owner,
      products: ['inventory'],
    });
    await made.changes.cancelSubscription({ scope: SHOP, actor: owner });
    await made.changes.resumeSubscription({ scope: SHOP, actor: owner });
    const event = (details: Record<string, string>) => ({
      scope: SHOP,
      actorId: owner.userId,
      action: 'update',
      entityType: 'core.subscription',
      entityId: SUBSCRIPTION_ID,
      details,
    });
    expect(made.audit.events).toEqual([
      event({ change: 'add_products', products: 'inventory' }),
      event({ change: 'switch_cycle', cycle: 'yearly' }),
      event({ change: 'remove_products', products: 'inventory' }),
      event({ change: 'cancel' }),
      event({ change: 'resume' }),
    ]);
  });

  it.failing('records an addition charge, and HK’s move', async () => {
    const made = await world();
    await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });
    await made.payFirstPeriod();
    made.clock.set('2026-04-29T09:00:00.000Z');
    const { addition } = await made.add('inventory');
    await made.changes.movePrices({
      staff: pricing,
      scope: SHOP,
      priceBookId: 'book-cm-2',
      from: '2026-06-01T00:00:00.000Z',
    });
    expect(made.audit.events).toEqual([
      {
        scope: SHOP,
        actorId: owner.userId,
        action: 'create',
        entityType: 'core.charge',
        entityId: addition?.charge.id,
        details: {
          kind: 'addition',
          collection: 'manual',
          status: 'OPEN',
          products: 'inventory',
        },
      },
      {
        scope: SHOP,
        actorId: pricing.staffId,
        action: 'update',
        entityType: 'core.subscription',
        entityId: SUBSCRIPTION_ID,
        details: {
          change: 'move_prices',
          priceBookId: 'book-cm-2',
          from: '2026-06-01T00:00:00.000Z',
        },
      },
    ]);
  });
});
