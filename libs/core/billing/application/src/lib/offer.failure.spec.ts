import {
  CM_BOOK,
  CM_BOOK_V2,
  type CountryProducts,
} from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  BILLING_APP_ERRORS,
  BILLING_STAFF_PERMISSIONS,
  createBilling,
} from './billing';
import {
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
} from './in-memory';
import type { Actor, BusinessScope, StaffActor } from './ports';

/**
 * ⚑ Money path: what a business may choose, and at what price (ADR 0144).
 * These tests were written before the code, against the contract in
 * billing.ts, and are not changed when the code is built: only
 * `it.failing` becomes `it`.
 *
 * Every price, id and name is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const SHOP: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const ELSEWHERE: BusinessScope = {
  tenantId: id(0xf002),
  businessId: id(0xb002),
};
const NOWHERE: BusinessScope = { tenantId: id(0xf003), businessId: id(0xb003) };
const COUNTRY = CM_BOOK.country;

/** The country offers all the test book prices but Payroll, and HR in beta. */
const OFFERED: CountryProducts = {
  accounting: 'AVAILABLE',
  sales: 'AVAILABLE',
  purchases: 'AVAILABLE',
  inventory: 'AVAILABLE',
  pos: 'AVAILABLE',
  hr: 'BETA',
};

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

const world = () => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock('2026-03-15T09:00:00.000Z');
  const shop = { country: COUNTRY, timeZone: 'Africa/Douala' };
  const billing = createBilling({
    ...store,
    profiles: createFixedBusinessProfiles(
      {
        [`${SHOP.tenantId}/${SHOP.businessId}`]: shop,
        [`${ELSEWHERE.tenantId}/${ELSEWHERE.businessId}`]: shop,
      },
      { [COUNTRY]: ['XAF'] },
      { [COUNTRY]: OFFERED },
    ),
    usage: createFixedUsage(),
    trials: createFakeTrialStarter(clock),
    clock,
    newId: sequentialIds(0x9),
  });
  const publish = (book: unknown = CM_BOOK) =>
    billing.publishPriceBook({ staff: pricing, book });
  const offer = (actor: Actor = owner, scope = SHOP) =>
    billing.offer({ scope, actor });
  return { billing, publish, offer };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

const priceOf = (
  offer: Awaited<ReturnType<ReturnType<typeof world>['offer']>>,
  key: string,
) => offer.products.find((product) => product.key === key)?.monthly;

describe('what a business is offered', () => {
  it.failing(
    'is what the book prices and the country offers, with the trial',
    async () => {
      const made = world();
      await made.publish();
      const offer = await made.offer();
      expect(offer.products.map((product) => product.key)).toEqual([
        'sales',
        'purchases',
        'inventory',
        'pos',
        'hr',
      ]);
      expect(offer.products.at(-1)).toMatchObject({
        key: 'hr',
        status: 'BETA',
      });
      expect(offer).toMatchObject({
        currency: 'XAF',
        base: { monthly: '5000', included: { users: 2, branches: 1 } },
        yearlyMonthsCharged: 10,
        trialDays: 30,
      });
      expect(offer.bundles.map((bundle) => bundle.key)).toEqual(['retail']);
    },
  );

  it.failing(
    'is for whoever may see billing, in a business that exists',
    async () => {
      const made = world();
      await made.publish();
      expect((await made.offer(accountant)).products).not.toEqual([]);
      expect(await errorOf(() => made.offer(cashier))).toBe(
        BILLING_APP_ERRORS.ACCESS_DENIED,
      );
      expect(await errorOf(() => made.offer(owner, NOWHERE))).toBe(
        BILLING_APP_ERRORS.BUSINESS_NOT_FOUND,
      );
    },
  );

  it.failing(
    'is refused where HK publishes no book for the country',
    async () => {
      expect(await errorOf(() => world().offer())).toBe(
        BILLING_APP_ERRORS.PRICE_BOOK_NOT_FOUND,
      );
    },
  );

  it.failing(
    'is priced from the book the business is on, not from a later one',
    async () => {
      const made = world();
      await made.publish();
      await made.billing.startSubscription({
        scope: SHOP,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      await made.publish(CM_BOOK_V2);
      expect(priceOf(await made.offer(), 'sales')).toBe('10000');
      // A business with no subscription yet is offered the current book.
      expect(priceOf(await made.offer(owner, ELSEWHERE), 'sales')).toBe(
        '12000',
      );
    },
  );

  it.failing('is priced from the book negotiated for its tenant', async () => {
    const made = world();
    await made.publish();
    await made.publish({
      ...CM_BOOK,
      id: 'book-cm-shop',
      tenantId: TENANT,
      products: {
        ...CM_BOOK.products,
        sales: { monthly: '7500', included: {} },
      },
    });
    expect(priceOf(await made.offer(), 'sales')).toBe('7500');
    expect(priceOf(await made.offer(owner, ELSEWHERE), 'sales')).toBe('10000');
  });
});
