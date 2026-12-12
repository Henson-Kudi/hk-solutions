import type { ProductKey } from '@hk/contracts/product-manifest';
import { CM_BOOK, SUBSCRIPTION_ERRORS } from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  BILLING_APP_ERRORS,
  BILLING_STAFF_PERMISSIONS,
  createBilling,
} from './billing';
import { createChanges } from './changes';
import { createCharging } from './charging';
import {
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBillingPolicy,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
  createRecordingClaims,
} from './in-memory';
import type { Actor, BillingUnitOfWork, BusinessScope } from './ports';

/**
 * ⚑ Money path: paying early with an addition open, and changes to a
 * subscription that meet (ADR 0102). Written before the code and merged
 * marked `it.failing`. The implementation PR turns each into `it` and
 * changes nothing else here.
 *
 * The business is in Douala, with Sales: 15 000 francs a month. Inventory
 * is 8 000 more, Purchases 6 000. Its first paid period runs from 14 April
 * to 14 May at 09:00 UTC. On 12 May two of its 30 days are left, so adding
 * Inventory costs 8 000 x 2 / 30 = 533. Every price, id and name is
 * invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const COUNTRY = CM_BOOK.country;
const TWO_DAYS_LEFT = '2026-05-12T09:00:00.000Z';
const NEXT_PERIOD = {
  startsAt: '2026-05-14T09:00:00.000Z',
  endsAt: '2026-06-14T09:00:00.000Z',
};
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

type Read = 'subscription' | 'addition';

/**
 * A business two days before its paid period ends, and a way to have
 * another request land just after the next one has read something.
 */
const world = async () => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock('2026-03-15T09:00:00.000Z');
  const usage = createFixedUsage();
  const claims = createRecordingClaims();
  const policy = createFixedBillingPolicy();
  const trials = createFakeTrialStarter(clock);
  const profiles = createFixedBusinessProfiles(
    {
      [`${SHOP.tenantId}/${SHOP.businessId}`]: {
        country: COUNTRY,
        timeZone: 'Africa/Douala',
      },
    },
    { [COUNTRY]: ['XAF'] },
  );

  /** What lands, and once which thing was read. */
  let landing: { after: Read; run: () => Promise<unknown> } | null = null;
  let seen = new Set<Read>();
  const unitOfWork: BillingUnitOfWork = {
    ...store.unitOfWork,
    tenant: async (scope, work) => {
      seen = new Set();
      const result = await store.unitOfWork.tenant(scope, work);
      if (landing && seen.has(landing.after)) {
        const { run } = landing;
        landing = null;
        await run();
      }
      return result;
    },
  };
  const watched = {
    ...store,
    unitOfWork,
    subscriptions: {
      ...store.subscriptions,
      getSubscription: () => {
        seen.add('subscription');
        return store.subscriptions.getSubscription();
      },
    },
    charges: {
      ...store.charges,
      findOpenAddition: () => {
        seen.add('addition');
        return store.charges.findOpenAddition();
      },
    },
  };

  const services = (
    storage: typeof store,
    ids: { charging: number; changes: number },
  ) => {
    const charging = createCharging({
      ...storage,
      claims,
      profiles,
      usage,
      policy,
      clock,
      newId: sequentialIds(ids.charging),
    });
    const changes = createChanges({
      ...storage,
      claims,
      usage,
      trials,
      policy,
      charging,
      clock,
      newId: sequentialIds(ids.changes),
    });
    return { charging, changes };
  };
  /** The request a test is about, and the other one, which meets it. */
  const { charging, changes } = services(watched, {
    charging: 0xc,
    changes: 0xd,
  });
  const other = services(store, { charging: 0xca, changes: 0xda });

  const billing = createBilling({
    ...store,
    profiles,
    usage,
    trials,
    clock,
    newId: sequentialIds(0x9),
  });
  await billing.publishPriceBook({
    staff: {
      staffId: id(0x5a1),
      permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
    },
    book: CM_BOOK,
  });
  await billing.startSubscription({
    scope: SHOP,
    actor: owner,
    products: ['sales'],
    cycle: 'monthly',
  });

  let payments = 0;
  const pay = async (
    chargeId: string,
    amount: string,
    receivedAt = clock.now(),
  ) => {
    payments += 1;
    return (
      await other.charging.confirmPayment({
        scope: SHOP,
        chargeId,
        paymentId: `pay-${payments}`,
        amount,
        currency: 'XAF',
        receivedAt,
      })
    ).record;
  };
  const first = await other.charging.issuePeriodCharge({ scope: SHOP });
  await pay(first.charge.id, '15000', '2026-03-25T12:00:00.000Z');
  clock.set(TWO_DAYS_LEFT);

  const add = (product: ProductKey, by = changes) =>
    by.addProducts({ scope: SHOP, actor: owner, products: [product] });
  return {
    store,
    clock,
    claims,
    charging,
    other,
    pay,
    add,
    /** Issues a charge for an addition, which must not be free. */
    addition: async () => {
      const { addition } = await add('inventory');
      if (!addition) throw new Error('expected a charge');
      return addition.charge;
    },
    issue: () => charging.issuePeriodCharge({ scope: SHOP }),
    once: (after: Read, run: () => Promise<unknown>) => {
      landing = { after, run };
    },
    account: () => other.charging.getAccount({ scope: SHOP, actor: owner }),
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

describe('paying for the next period while an addition is open', () => {
  it.failing(
    'cancels the addition, and a payment on its way for it becomes credit',
    async () => {
      const made = await world();
      const addition = await made.addition();
      expect(addition).toMatchObject({ amount: '533', status: 'OPEN' });
      const renewal = await made.issue();
      await made.pay(renewal.charge.id, '15000');

      const renewed = await made.account();
      expect(renewed.openAddition).toBeNull();
      expect(renewed.subscription?.subscription).toMatchObject({
        products: ['sales'],
        period: NEXT_PERIOD,
      });

      expect(await made.pay(addition.id, '533')).toMatchObject({
        outcome: 'credited',
        reason: 'not_open',
      });
      const after = await made.account();
      expect(after.credit).toEqual({ XAF: '533' });
      expect(after.subscription?.subscription.products).toEqual(['sales']);
      expect(
        made.claims.written
          .at(-1)
          ?.items.map((item: { product: string }) => item.product),
      ).toEqual(['core', 'sales']);
    },
  );

  it.failing('gives back the credit the addition had used', async () => {
    const made = await world();
    const renewal = await made.issue();
    // Too little for the renewal: kept as credit, which the addition uses.
    await made.pay(renewal.charge.id, '200');
    expect(await made.addition()).toMatchObject({
      creditApplied: '200',
      due: '333',
    });
    expect((await made.account()).credit).toEqual({});
    await made.pay(renewal.charge.id, '15000');
    expect((await made.account()).credit).toEqual({ XAF: '200' });
  });

  it.failing(
    'does so when credit pays for the period, asked for by the owner',
    async () => {
      const made = await world();
      const addition = await made.addition();
      await made.pay(addition.id, '20000');
      expect((await made.issue()).charge.status).toBe('PAID');
      const after = await made.account();
      expect(after.openAddition).toBeNull();
      expect(after.subscription?.subscription.period).toEqual(NEXT_PERIOD);
      expect(after.credit).toEqual({ XAF: '5000' });
    },
  );

  it.failing(
    'does so when credit pays for the period, issued by the scheduler',
    async () => {
      const made = await world();
      const addition = await made.addition();
      await made.pay(addition.id, '20000');
      const [note] = await made.store.renewals.claimDue(
        TWO_DAYS_LEFT,
        1,
        '2026-05-12T10:00:00.000Z',
      );
      if (!note) throw new Error('expected the business to be due');
      const looked = await made.other.charging.renewDue({ note });
      expect(looked.issued?.charge.status).toBe('PAID');
      const after = await made.account();
      expect(after.openAddition).toBeNull();
      expect(after.subscription?.subscription.products).toEqual(['sales']);
    },
  );

  // Already so: what the owner does next.
  it('lets the product be added again, at the price of the period now paid for', async () => {
    const made = await world();
    const renewal = await made.issue();
    await made.pay(renewal.charge.id, '15000');
    const again = await made.addition();
    expect(again).toMatchObject({
      amount: '8000',
      expiresAt: NEXT_PERIOD.endsAt,
    });
    await made.pay(again.id, '8000');
    expect((await made.account()).subscription?.subscription).toMatchObject({
      products: ['sales', 'inventory'],
      period: NEXT_PERIOD,
    });
  });
});

describe('adding a product when the hours left cost nothing', () => {
  it.failing(
    'gives what an open addition was for too, and cancels it',
    async () => {
      const made = await world();
      const addition = await made.addition();
      // Less than a day of the period is left.
      made.clock.set('2026-05-13T12:00:00.000Z');
      const change = await made.add('purchases');
      expect(change.addition).toBeNull();
      const products = ['sales', 'purchases', 'inventory'];
      expect(change.subscription.subscription.products).toEqual(products);
      expect((await made.account()).openAddition).toBeNull();
      // Paid all the same, it takes nothing away.
      await made.pay(addition.id, '533');
      const after = await made.account();
      expect(after.subscription?.subscription.products).toEqual(products);
      expect(after.credit).toEqual({ XAF: '533' });
    },
  );
});

describe('adding a product as something else changes', () => {
  it.failing(
    'is refused when another product is added meanwhile, whose charge stands',
    async () => {
      const made = await world();
      made.once('addition', () => made.add('purchases', made.other.changes));
      expect(await errorOf(() => made.add('inventory'))).toBe(
        BILLING_APP_ERRORS.CHANGED_MEANWHILE,
      );
      expect((await made.account()).openAddition).toMatchObject({
        charge: { amount: '400', status: 'OPEN' },
        terms: { products: ['sales', 'purchases'] },
      });
      // Asked again, it is for both.
      const { addition } = await made.add('inventory');
      expect(addition?.terms.products).toEqual([
        'sales',
        'purchases',
        'inventory',
      ]);
    },
  );

  it.failing(
    'is refused when the subscription is cancelled meanwhile',
    async () => {
      const made = await world();
      made.once('addition', () =>
        made.other.changes.cancelSubscription({ scope: SHOP, actor: owner }),
      );
      expect(await errorOf(() => made.add('inventory'))).toBe(
        BILLING_APP_ERRORS.CHANGED_MEANWHILE,
      );
      const after = await made.account();
      expect(after.subscription?.subscription.cancelled).toBe(true);
      expect(after.openAddition).toBeNull();
      expect(await errorOf(() => made.add('inventory'))).toBe(
        SUBSCRIPTION_ERRORS.CANCELLED,
      );
    },
  );

  it.failing('is refused when the next period is paid meanwhile', async () => {
    const made = await world();
    const renewal = await made.issue();
    made.once('addition', () => made.pay(renewal.charge.id, '15000'));
    expect(await errorOf(() => made.add('inventory'))).toBe(
      BILLING_APP_ERRORS.CHANGED_MEANWHILE,
    );
    const after = await made.account();
    expect(after.openAddition).toBeNull();
    expect(after.subscription?.subscription.period).toEqual(NEXT_PERIOD);
  });
});

describe('issuing the charge for a period as something else changes', () => {
  it.failing(
    'is refused when the subscription is cancelled meanwhile',
    async () => {
      const made = await world();
      made.once('subscription', () =>
        made.other.changes.cancelSubscription({ scope: SHOP, actor: owner }),
      );
      expect(await errorOf(made.issue)).toBe(
        BILLING_APP_ERRORS.CHANGED_MEANWHILE,
      );
      const after = await made.account();
      expect(after.subscription?.subscription.cancelled).toBe(true);
      expect(after.openCharge).toBeNull();
    },
  );

  it.failing(
    'is refused when the cycle is switched meanwhile, and asked again is for the new one',
    async () => {
      const made = await world();
      made.once('subscription', () =>
        made.other.changes.switchCycle({
          scope: SHOP,
          actor: owner,
          cycle: 'yearly',
        }),
      );
      expect(await errorOf(made.issue)).toBe(
        BILLING_APP_ERRORS.CHANGED_MEANWHILE,
      );
      expect((await made.account()).openCharge).toBeNull();
      expect((await made.issue()).terms.cycle).toBe('yearly');
    },
  );

  // Already so, and to stay so.
  it('returns the charge that was issued meanwhile', async () => {
    const made = await world();
    made.once('subscription', () =>
      made.other.charging.issuePeriodCharge({ scope: SHOP }),
    );
    const issued = await made.issue();
    expect((await made.account()).charges).toHaveLength(2);
    expect((await made.account()).openCharge).toEqual(issued);
  });
});
