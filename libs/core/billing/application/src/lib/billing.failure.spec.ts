import {
  BILLING_ERRORS,
  CM_BOOK,
  CM_BOOK_V2,
  type PriceBook,
} from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  BILLING_APP_ERRORS,
  BILLING_STAFF_PERMISSIONS,
  BILLING_USE_CASES,
  createBilling,
} from './billing';
import {
  priceBookStoreConformance,
  subscriptionRepositoryConformance,
} from './conformance';
import {
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
  createRecordingBillingAudit,
} from './in-memory';
import type { Actor, BusinessScope, StaffActor } from './ports';

/**
 * ⚑ Money path: billing's use cases, part 1 (ADR 0049). The use-case tests
 * were written before the code, against the contract in billing.ts. Each
 * is marked `it.failing` until the implementation PR, which turns it into
 * `it` and changes nothing else here.
 *
 * The storage tests at the top are not: they test the in-memory storage
 * this file uses, which exists already.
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
const NOW = '2026-03-15T09:00:00.000Z';
const COUNTRY = CM_BOOK.country;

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
const support: StaffActor = { staffId: id(0x5a2), permissions: [] };

const world = (
  trialOptions: { tried?: readonly string[]; failOn?: string } = {},
) => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock(NOW);
  const audit = createRecordingBillingAudit();
  const usage = createFixedUsage();
  const trials = createFakeTrialStarter(clock, trialOptions);
  const billing = createBilling({
    ...store,
    profiles: createFixedBusinessProfiles(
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
    ),
    usage,
    trials,
    clock,
    newId: sequentialIds(0x9),
    audit,
  });
  const publish = (book: unknown = CM_BOOK, staff = pricing) =>
    billing.publishPriceBook({ staff, book });
  const start = (
    products: readonly string[] = ['inventory', 'sales'],
    scope = SHOP,
    actor = owner,
  ) =>
    billing.startSubscription({
      scope,
      actor,
      products: products as never,
      cycle: 'monthly',
    });
  return { store, clock, audit, usage, trials, billing, publish, start };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['field'], error.details?.['reason']]
          .filter(Boolean)
          .join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of [
    ...priceBookStoreConformance,
    ...subscriptionRepositoryConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryBillingStore()));
  }
});

describe('the billing use cases', () => {
  it('all need the server: nothing about money is decided on a device', () => {
    expect(
      Object.values(BILLING_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('publishing a price book', () => {
  it.failing(
    'makes it the book new subscriptions start on, and records who published it',
    async () => {
      const made = world();
      expect(await made.publish()).toEqual(CM_BOOK);
      expect(
        await made.billing.currentPriceBook({
          country: COUNTRY,
          tenantId: null,
        }),
      ).toEqual(CM_BOOK);
      expect(made.audit.events).toEqual([
        {
          scope: null,
          actorId: pricing.staffId,
          action: 'create',
          entityType: 'core.price_book',
          entityId: 'book-cm-1',
          details: {
            country: COUNTRY,
            currency: 'XAF',
            version: 1,
            tenantId: null,
          },
        },
      ]);
    },
  );

  it.failing('needs the staff permission', async () => {
    const made = world();
    expect(await errorOf(() => made.publish(CM_BOOK, support))).toBe(
      BILLING_APP_ERRORS.ACCESS_DENIED,
    );
    expect(
      await errorOf(() =>
        made.billing.currentPriceBook({ country: COUNTRY, tenantId: null }),
      ),
    ).toBe(BILLING_APP_ERRORS.PRICE_BOOK_NOT_FOUND);
  });

  it.failing(
    'takes versions in order, one after another, and keeps the earlier ones',
    async () => {
      const made = world();
      expect(await errorOf(() => made.publish(CM_BOOK_V2))).toBe(
        `${BILLING_ERRORS.FIELD_INVALID} version not_next`,
      );
      await made.publish();
      expect(
        await errorOf(() => made.publish({ ...CM_BOOK, id: 'book-cm-1b' })),
      ).toBe(`${BILLING_ERRORS.FIELD_INVALID} version not_next`);
      expect(
        await errorOf(() => made.publish({ ...CM_BOOK_V2, version: 3 })),
      ).toBe(`${BILLING_ERRORS.FIELD_INVALID} version not_next`);
      await made.publish(CM_BOOK_V2);
      expect(
        (
          await made.billing.currentPriceBook({
            country: COUNTRY,
            tenantId: null,
          })
        ).id,
      ).toBe('book-cm-2');
      // The first is still there for the subscriptions on it.
      expect(
        await made.store.unitOfWork.system(() =>
          made.store.priceBooks.findBook('book-cm-1'),
        ),
      ).toEqual(CM_BOOK);
    },
  );

  it.failing('is refused for an id already published', async () => {
    const made = world();
    await made.publish();
    expect(
      await errorOf(() => made.publish({ ...CM_BOOK_V2, id: 'book-cm-1' })),
    ).toBe(BILLING_APP_ERRORS.PRICE_BOOK_EXISTS);
  });

  it.failing(
    'is refused in a currency the country’s businesses do not keep their books in',
    async () => {
      const made = world();
      expect(
        await errorOf(() => made.publish({ ...CM_BOOK, currency: 'EUR' })),
      ).toBe(`${BILLING_ERRORS.FIELD_INVALID} currency not_the_countrys`);
    },
  );

  it.failing(
    'is refused as a price book is: a wrong amount, a bundle too generous',
    async () => {
      const made = world();
      expect(
        await errorOf(() =>
          made.publish({ ...CM_BOOK, base: { monthly: '-1', included: {} } }),
        ),
      ).toBe(`${BILLING_ERRORS.FIELD_INVALID} base amount_invalid`);
      expect(await errorOf(() => made.publish(null))).toBe(
        `${BILLING_ERRORS.FIELD_INVALID} book invalid`,
      );
      expect(made.audit.events).toEqual([]);
    },
  );

  it.failing(
    'for one tenant counts its versions apart, and is that tenant’s alone',
    async () => {
      const made = world();
      await made.publish();
      await made.publish(CM_BOOK_V2);
      const negotiated: PriceBook = {
        ...CM_BOOK,
        id: 'book-cm-shop',
        tenantId: TENANT,
        trialDays: 60,
      };
      expect(await made.publish(negotiated)).toEqual(negotiated);
      expect(
        (
          await made.billing.currentPriceBook({
            country: COUNTRY,
            tenantId: TENANT,
          })
        ).id,
      ).toBe('book-cm-shop');
      expect(
        (
          await made.billing.currentPriceBook({
            country: COUNTRY,
            tenantId: ELSEWHERE.tenantId,
          })
        ).id,
      ).toBe('book-cm-2');
      expect(
        (
          await made.billing.currentPriceBook({
            country: COUNTRY,
            tenantId: null,
          })
        ).id,
      ).toBe('book-cm-2');
    },
  );
});

describe('a quote for anyone', () => {
  it.failing('is priced from the country’s public book', async () => {
    const made = world();
    await made.publish();
    const quote = await made.billing.quoteFor({
      country: COUNTRY,
      products: ['pos', 'sales', 'inventory'],
      cycle: 'monthly',
      usage: { users: 10, warehouses: 1, branches: 1 },
    });
    expect(quote.total).toBe('37000');
    await made.publish(CM_BOOK_V2);
    // Sales is 12 000 in the second book, and the bundle takes 2 700 off.
    expect(
      (
        await made.billing.quoteFor({
          country: COUNTRY,
          products: ['pos', 'sales', 'inventory'],
          cycle: 'monthly',
          usage: {},
        })
      ).total,
    ).toBe('29300');
  });

  it.failing(
    'is refused where HK publishes no book, and as a quote is refused',
    async () => {
      const made = world();
      const ask = (products: readonly string[]) =>
        made.billing.quoteFor({
          country: COUNTRY,
          products: products as never,
          cycle: 'monthly',
          usage: {},
        });
      expect(await errorOf(() => ask(['sales']))).toBe(
        BILLING_APP_ERRORS.PRICE_BOOK_NOT_FOUND,
      );
      await made.publish();
      expect(await errorOf(() => ask(['pos', 'sales']))).toBe(
        BILLING_ERRORS.REQUIREMENT_MISSING,
      );
      expect(await errorOf(() => ask(['crm']))).toBe(
        BILLING_ERRORS.PRODUCT_NOT_OFFERED,
      );
    },
  );
});

describe('a quote for a business', () => {
  const ask = (made: ReturnType<typeof world>, actor = owner, scope = SHOP) =>
    made.billing.quote({
      scope,
      actor,
      products: ['sales', 'inventory', 'pos'],
      cycle: 'monthly',
    });

  it.failing('counts what the business uses now', async () => {
    const made = world();
    await made.publish();
    made.usage.set({ users: 10, warehouses: 1, branches: 1 });
    expect((await ask(made)).total).toBe('37000');
    made.usage.set({ users: 3 });
    expect((await ask(made, accountant)).total).toBe('27500');
  });

  it.failing(
    'is for whoever may see billing, in a business that exists',
    async () => {
      const made = world();
      await made.publish();
      expect(await errorOf(() => ask(made, cashier))).toBe(
        BILLING_APP_ERRORS.ACCESS_DENIED,
      );
      expect(await errorOf(() => ask(made, owner, NOWHERE))).toBe(
        BILLING_APP_ERRORS.BUSINESS_NOT_FOUND,
      );
    },
  );

  it.failing(
    'is priced from the book the business is on, not from a later one',
    async () => {
      const made = world();
      await made.publish();
      await made.start(['sales', 'inventory', 'pos']);
      await made.publish(CM_BOOK_V2);
      expect((await ask(made)).total).toBe('27500');
      // A business with no subscription yet is quoted the current book.
      expect((await ask(made, owner, ELSEWHERE)).total).toBe('29300');
    },
  );

  it.failing('is priced from the book negotiated for its tenant', async () => {
    const made = world();
    await made.publish();
    await made.publish({
      ...CM_BOOK,
      id: 'book-cm-shop',
      tenantId: TENANT,
      base: { monthly: '0', included: { users: 2, branches: 1 } },
    });
    expect((await ask(made)).total).toBe('22500');
    expect((await ask(made, owner, ELSEWHERE)).total).toBe('27500');
  });
});

describe('starting a subscription', () => {
  it.failing(
    'puts the business on the current book, on trial, with nothing paid yet',
    async () => {
      const made = world();
      await made.publish();
      const started = await made.start();
      expect(started).toEqual({
        stored: {
          subscription: {
            // The first id the test's generator makes.
            id: '00000009-0000-7000-8000-000000000001',
            priceBookId: 'book-cm-1',
            priceBookVersion: 1,
            // In catalog order, whatever order they were chosen in.
            products: ['sales', 'inventory'],
            cycle: 'monthly',
            anchorDay: 1,
            period: null,
            pending: { removeProducts: [], cycle: null, priceBook: null },
            cancelled: false,
          },
          trialEndsAt: '2026-04-14T09:00:00.000Z',
          version: 1,
        },
        trialled: ['core', 'sales', 'inventory'],
      });
      expect(made.trials.asked).toEqual([
        { product: 'core', days: 30, included: { users: 2, branches: 1 } },
        { product: 'sales', days: 30, included: {} },
        { product: 'inventory', days: 30, included: { warehouses: 1 } },
      ]);
      expect(
        await made.billing.getSubscription({ scope: SHOP, actor: accountant }),
      ).toEqual(started.stored);
    },
  );

  it.failing('is the owner’s to do, once', async () => {
    const made = world();
    await made.publish();
    expect(await errorOf(() => made.start(['sales'], SHOP, accountant))).toBe(
      BILLING_APP_ERRORS.ACCESS_DENIED,
    );
    await made.start();
    expect(await errorOf(() => made.start(['sales']))).toBe(
      BILLING_APP_ERRORS.SUBSCRIPTION_EXISTS,
    );
    // No trial was asked for the second time.
    expect(made.trials.asked).toHaveLength(3);
  });

  it.failing(
    'is refused before anything is written when the selection cannot be',
    async () => {
      const made = world();
      expect(await errorOf(() => made.start())).toBe(
        BILLING_APP_ERRORS.PRICE_BOOK_NOT_FOUND,
      );
      await made.publish();
      expect(await errorOf(() => made.start(['pos', 'sales']))).toBe(
        BILLING_ERRORS.REQUIREMENT_MISSING,
      );
      expect(await errorOf(() => made.start(['crm']))).toBe(
        BILLING_ERRORS.PRODUCT_NOT_OFFERED,
      );
      expect(await errorOf(() => made.start(['sales'], NOWHERE))).toBe(
        BILLING_APP_ERRORS.BUSINESS_NOT_FOUND,
      );
      expect(made.trials.asked).toEqual([]);
      expect(
        await made.billing.getSubscription({ scope: SHOP, actor: owner }),
      ).toBeNull();
    },
  );

  it.failing(
    'gives no second trial of a product the business tried before',
    async () => {
      const made = world({ tried: ['sales'] });
      await made.publish();
      const started = await made.start();
      expect(started.trialled).toEqual(['core', 'inventory']);
      expect(started.stored.trialEndsAt).toBe('2026-04-14T09:00:00.000Z');
      expect(started.stored.subscription.products).toEqual([
        'sales',
        'inventory',
      ]);
    },
  );

  it.failing('has no trial end when nothing went on trial', async () => {
    const tried = world({ tried: ['core', 'sales', 'inventory'] });
    await tried.publish();
    expect(await tried.start()).toMatchObject({
      trialled: [],
      stored: { trialEndsAt: null },
    });

    const noTrial = world();
    await noTrial.publish({ ...CM_BOOK, trialDays: 0 });
    expect(await noTrial.start()).toMatchObject({
      trialled: [],
      stored: { trialEndsAt: null },
    });
    expect(noTrial.trials.asked).toEqual([]);
  });

  it.failing(
    'leaves no subscription when a trial could not start',
    async () => {
      const made = world({ failOn: 'inventory' });
      await made.publish();
      expect(await errorOf(() => made.start())).toBe('TEST_TRIAL_FAILED');
      expect(
        await made.billing.getSubscription({ scope: SHOP, actor: owner }),
      ).toBeNull();
    },
  );

  it.failing(
    'starts a tenant with a negotiated book on that book',
    async () => {
      const made = world();
      await made.publish();
      await made.publish({
        ...CM_BOOK,
        id: 'book-cm-shop',
        tenantId: TENANT,
        trialDays: 60,
      });
      const started = await made.start();
      expect(started.stored.subscription).toMatchObject({
        priceBookId: 'book-cm-shop',
        priceBookVersion: 1,
      });
      expect(started.stored.trialEndsAt).toBe('2026-05-14T09:00:00.000Z');
      expect(
        (await made.start(['sales'], ELSEWHERE)).stored.subscription
          .priceBookId,
      ).toBe('book-cm-1');
    },
  );

  it.failing('records what was chosen, never an amount', async () => {
    const made = world();
    await made.publish();
    const started = await made.start();
    expect(made.audit.events[1]).toEqual({
      scope: SHOP,
      actorId: owner.userId,
      action: 'create',
      entityType: 'core.subscription',
      entityId: started.stored.subscription.id,
      details: {
        priceBookId: 'book-cm-1',
        priceBookVersion: 1,
        products: 'sales,inventory',
        cycle: 'monthly',
      },
    });
  });
});

describe('reading a subscription', () => {
  it.failing(
    'is for whoever may see billing, and gives nothing before there is one',
    async () => {
      const made = world();
      expect(
        await made.billing.getSubscription({ scope: SHOP, actor: accountant }),
      ).toBeNull();
      expect(
        await errorOf(() =>
          made.billing.getSubscription({ scope: SHOP, actor: cashier }),
        ),
      ).toBe(BILLING_APP_ERRORS.ACCESS_DENIED);
    },
  );
});
