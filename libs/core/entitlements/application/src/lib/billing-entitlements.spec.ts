import { ENTITLEMENT_ERRORS, addDays } from '@hk/core/entitlements/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  createBillingEntitlements,
  createBillingPolicy,
} from './billing-entitlements';
import { STAFF_PERMISSIONS, createEntitlements } from './entitlements';
import {
  createFixedEntitlementsClock,
  createInMemoryEntitlementsStore,
} from './in-memory';
import type { BusinessScope, StaffActor } from './ports';

/**
 * Entitlements, as billing needs it: the answer to billing's `TrialStarter`
 * and `SubscriptionClaims` ports. Every call is made as billing makes it,
 * from inside a unit of work open for the business (ADR 0056).
 *
 * Every id and reason here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const NOW = '2026-03-15T09:00:00.000Z';

const support: StaffActor = {
  staffId: id(0x5a1),
  permissions: [
    STAFF_PERMISSIONS.viewClaims,
    STAFF_PERMISSIONS.grant,
    STAFF_PERMISSIONS.setPolicy,
  ],
};

const world = () => {
  const store = createInMemoryEntitlementsStore();
  const clock = createFixedEntitlementsClock(NOW);
  const service = createEntitlements({
    ...store,
    clock,
    newId: sequentialIds(0x9),
  });
  const forBilling = createBillingEntitlements({
    entitlements: service,
    claims: store.claims,
    unitOfWork: store.unitOfWork,
  });
  /** As billing does: its own unit of work for the business, open. */
  const insideTheShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  const claims = async () =>
    (await service.listClaims({ staff: support, scope: SHOP })).map(
      (claim) => `${claim.source} ${claim.product}`,
    );
  const trial = (product: string, days = 30) =>
    insideTheShop(() =>
      forBilling.startTrial({
        scope: SHOP,
        product,
        days,
        included: (product === 'core' ? { users: 2 } : {}) as Record<
          string,
          number
        >,
      }),
    );
  return { store, clock, service, forBilling, insideTheShop, claims, trial };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : (error as Error).message;
  }
  return 'nothing was thrown';
};

describe('entitlements, as billing needs it', () => {
  describe('starting a trial', () => {
    it('starts it and says when it ends', async () => {
      const made = world();
      expect(await made.trial('core')).toEqual({
        started: true,
        endsAt: addDays(NOW, 30),
      });
      expect(await made.trial('sales', 14)).toEqual({
        started: true,
        endsAt: addDays(NOW, 14),
      });
      expect(await made.claims()).toEqual(['TRIAL core', 'TRIAL sales']);
      expect(await made.service.enabledProducts(SHOP)).toEqual(['sales']);
    });

    it('says nothing started, and writes nothing, for a product tried before', async () => {
      const made = world();
      await made.trial('sales');
      // Long after that trial ended: a product is tried once.
      made.clock.set(addDays(NOW, 400));
      expect(await made.trial('sales')).toEqual({
        started: false,
        endsAt: null,
      });
      expect(await made.claims()).toEqual(['TRIAL sales']);
    });

    it('says nothing started for a product the business already has', async () => {
      const made = world();
      await made.service.grant({
        staff: support,
        scope: SHOP,
        product: 'sales',
        included: {},
        reason: 'A pilot customer.',
        endsAt: addDays(NOW, 90),
      });
      expect(await made.trial('sales')).toEqual({
        started: false,
        endsAt: null,
      });
      expect(await made.claims()).toEqual(['GRANT sales']);
    });

    it('starts the trial of a product once paid for, never tried, and since lapsed', async () => {
      const made = world();
      // A paid month that ended sixty days ago: read-only by now.
      await made.service.setSubscription({
        scope: SHOP,
        items: [
          {
            product: 'sales',
            included: {},
            startsAt: addDays(NOW, -90),
            endsAt: addDays(NOW, -60),
          },
        ],
      });
      expect(await made.service.enabledProducts(SHOP)).toEqual([]);
      expect((await made.trial('sales')).started).toBe(true);
      expect((await made.claims()).sort()).toEqual([
        'SUBSCRIPTION sales',
        'TRIAL sales',
      ]);
    });

    it('goes on with the next product after one that had nothing to try', async () => {
      const made = world();
      await made.trial('sales');
      const results = await made.insideTheShop(async () => {
        const each = [];
        for (const product of ['core', 'sales', 'purchases']) {
          each.push(
            await made.forBilling.startTrial({
              scope: SHOP,
              product,
              days: 30,
              included: {},
            }),
          );
        }
        return each.map((result) => result.started);
      });
      expect(results).toEqual([true, false, true]);
      expect((await made.claims()).sort()).toEqual([
        'TRIAL core',
        'TRIAL purchases',
        'TRIAL sales',
      ]);
    });

    it('throws any other refusal, so that billing’s unit of work is undone', async () => {
      const made = world();
      // The till needs sales and stock, and the business has neither.
      expect(await errorOf(() => made.trial('pos'))).toBe(
        ENTITLEMENT_ERRORS.REQUIREMENT_MISSING,
      );
      expect(await errorOf(() => made.trial('no_such_product'))).toBe(
        ENTITLEMENT_ERRORS.FIELD_INVALID,
      );
      expect(await errorOf(() => made.trial('sales', 0))).toBe(
        ENTITLEMENT_ERRORS.FIELD_INVALID,
      );
      expect(await made.claims()).toEqual([]);
    });

    it('throws when the trial is refused after it looked: two requests at once', async () => {
      const made = world();
      await made.trial('sales');
      // As the second of two requests sees it: no trial yet when it looks,
      // and its own row refused when it writes.
      const second = createBillingEntitlements({
        entitlements: made.service,
        claims: { listClaims: async () => [] },
        unitOfWork: made.store.unitOfWork,
      });
      expect(
        await errorOf(() =>
          made.insideTheShop(() =>
            second.startTrial({
              scope: SHOP,
              product: 'sales',
              days: 30,
              included: {},
            }),
          ),
        ),
      ).toBe(ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED);
    });

    it('opens its own unit of work when billing has none open', async () => {
      const made = world();
      expect(
        await made.forBilling.startTrial({
          scope: SHOP,
          product: 'core',
          days: 30,
          included: {},
        }),
      ).toEqual({ started: true, endsAt: addDays(NOW, 30) });
      expect(await made.claims()).toEqual(['TRIAL core']);
    });

    it('undoes a trial it started when billing fails afterwards', async () => {
      const made = world();
      expect(
        await errorOf(() =>
          made.insideTheShop(async () => {
            await made.forBilling.startTrial({
              scope: SHOP,
              product: 'core',
              days: 30,
              included: {},
            });
            throw new Error('the subscription could not be saved');
          }),
        ),
      ).toBe('the subscription could not be saved');
      expect(await made.claims()).toEqual([]);
      // The trial was never used: it starts the next time.
      expect((await made.trial('core')).started).toBe(true);
    });
  });

  describe('writing what a paid period gives', () => {
    const period = (products: readonly string[]) =>
      products.map((product) => ({
        product,
        included: (product === 'core' ? { users: 5 } : {}) as Record<
          string,
          number
        >,
        startsAt: NOW,
        endsAt: addDays(NOW, 30),
      }));

    it('writes a claim for each product and gives nothing back', async () => {
      const made = world();
      const answer = await made.insideTheShop(() =>
        made.forBilling.setSubscription({
          scope: SHOP,
          items: period(['core', 'sales']),
        }),
      );
      expect(answer).toBeUndefined();
      expect(await made.claims()).toEqual([
        'SUBSCRIPTION core',
        'SUBSCRIPTION sales',
      ]);
    });

    it('throws a refusal, so that the payment is not counted without it', async () => {
      const made = world();
      expect(
        await errorOf(() =>
          made.insideTheShop(() =>
            made.forBilling.setSubscription({
              scope: SHOP,
              items: period(['core', 'pos']),
            }),
          ),
        ),
      ).toBe(ENTITLEMENT_ERRORS.REQUIREMENT_MISSING);
      expect(await made.claims()).toEqual([]);
    });
  });
});

describe('HK’s settings, as billing reads them', () => {
  const SETTINGS = {
    priceMoveNoticeDays: 30,
    renewalLeadDays: 7,
    chargeValidDays: 5,
    expiryMarginHours: 48,
  };

  it('gives billing’s own settings, and the grace from entitlements’ policy', async () => {
    const made = world();
    const reader = createBillingPolicy({
      entitlements: made.service,
      settings: SETTINGS,
    });
    // The default grace, until HK's staff set another.
    expect(await reader.policy()).toEqual({ ...SETTINGS, graceDays: 7 });
    await made.service.setPolicy({
      staff: support,
      graceDays: 14,
      readOnlyDays: 90,
      version: 0,
    });
    // Read each time it is asked: the change is seen at once.
    expect(await reader.policy()).toEqual({ ...SETTINGS, graceDays: 14 });
  });

  it('keeps nothing but the four settings it was given', async () => {
    const made = world();
    const reader = createBillingPolicy({
      entitlements: made.service,
      settings: { ...SETTINGS, graceDays: 99 } as typeof SETTINGS,
    });
    expect(await reader.policy()).toEqual({ ...SETTINGS, graceDays: 7 });
  });

  it('refuses, when it is made, a setting that is not a whole number', () => {
    const made = world();
    for (const [field, value] of [
      ['priceMoveNoticeDays', -1],
      ['renewalLeadDays', 1.5],
      ['chargeValidDays', Number.NaN],
      ['chargeValidDays', '5'],
      ['expiryMarginHours', -1],
      ['expiryMarginHours', 0.5],
    ] as const) {
      let thrown: unknown = null;
      try {
        createBillingPolicy({
          entitlements: made.service,
          settings: { ...SETTINGS, [field]: value },
        });
      } catch (error) {
        thrown = error;
      }
      expect(isDomainError(thrown) ? thrown.code : 'nothing was thrown').toBe(
        ENTITLEMENT_ERRORS.FIELD_INVALID,
      );
      expect(isDomainError(thrown) ? thrown.details : null).toEqual({
        field,
      });
    }
  });

  it('takes zero days', async () => {
    const made = world();
    const reader = createBillingPolicy({
      entitlements: made.service,
      settings: {
        priceMoveNoticeDays: 0,
        renewalLeadDays: 0,
        chargeValidDays: 0,
        expiryMarginHours: 0,
      },
    });
    expect((await reader.policy()).renewalLeadDays).toBe(0);
  });
});
