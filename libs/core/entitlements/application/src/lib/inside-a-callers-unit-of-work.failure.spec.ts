import { ENTITLEMENT_ERRORS, addDays } from '@hk/core/entitlements/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { policyInsideABusinessConformance } from './conformance';
import { STAFF_PERMISSIONS, createEntitlements } from './entitlements';
import {
  createFixedEntitlementsClock,
  createInMemoryEntitlementsStore,
} from './in-memory';
import type { BusinessScope, StaffActor } from './ports';

/**
 * ⚑ Entitlements asked from inside another service's unit of work
 * (ADR 0056). Billing starts trials and writes claims in the unit of work
 * that saves the subscription or marks the charge paid (ADR 0049, ADR
 * 0050); identity asks which products are enabled while it authorises.
 *
 * Written before the code: each test is marked `it.failing` until the
 * implementation PR, which turns it into `it` and changes nothing else
 * here. Today every one of these calls is refused, because each use case
 * opens a system unit of work first and the caller's refuses that.
 *
 * Every id and reason here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const NOW = '2026-03-15T09:00:00.000Z';

const support: StaffActor = {
  staffId: id(0x5a1),
  permissions: [STAFF_PERMISSIONS.viewClaims, STAFF_PERMISSIONS.setPolicy],
};

const world = () => {
  const store = createInMemoryEntitlementsStore();
  const clock = createFixedEntitlementsClock(NOW);
  const service = createEntitlements({
    ...store,
    clock,
    newId: sequentialIds(0x9),
  });
  /** As another service does: its own unit of work for the business, open. */
  const insideTheShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  const claims = async () =>
    (await service.listClaims({ staff: support, scope: SHOP })).map(
      (claim) => `${claim.source} ${claim.product}`,
    );
  const period = (products: readonly string[], endsAt = addDays(NOW, 30)) =>
    products.map((product) => ({
      product,
      included: product === 'core' ? { users: 5 } : {},
      startsAt: NOW,
      endsAt,
    }));
  return { store, clock, service, insideTheShop, claims, period };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : (error as Error).message;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of policyInsideABusinessConformance) {
    it.failing(testCase.name, () =>
      testCase.run(createInMemoryEntitlementsStore()),
    );
  }
});

describe('inside a unit of work another service has open for the business', () => {
  it.failing(
    'a trial is started, as billing starts it with a subscription',
    async () => {
      const made = world();
      const started = await made.insideTheShop(async () => {
        const core = await made.service.startTrial({
          scope: SHOP,
          product: 'core',
          days: 30,
          included: { users: 2 },
        });
        const sales = await made.service.startTrial({
          scope: SHOP,
          product: 'sales',
          days: 30,
          included: {},
        });
        return [core, sales];
      });
      expect(started.map((claim) => claim.endsAt)).toEqual([
        addDays(NOW, 30),
        addDays(NOW, 30),
      ]);
      expect(await made.claims()).toEqual(['TRIAL core', 'TRIAL sales']);
    },
  );

  it.failing(
    'a trial already used is still refused there, and the caller decides what that means',
    async () => {
      const made = world();
      await made.service.startTrial({
        scope: SHOP,
        product: 'core',
        days: 30,
        included: {},
      });
      expect(
        await errorOf(() =>
          made.insideTheShop(() =>
            made.service.startTrial({
              scope: SHOP,
              product: 'core',
              days: 30,
              included: {},
            }),
          ),
        ),
      ).toBe(ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED);
    },
  );

  it.failing(
    'a paid period’s claims are written, as billing writes them with a payment',
    async () => {
      const made = world();
      await made.insideTheShop(() =>
        made.service.setSubscription({
          scope: SHOP,
          items: made.period(['core', 'sales']),
        }),
      );
      expect(await made.claims()).toEqual([
        'SUBSCRIPTION core',
        'SUBSCRIPTION sales',
      ]);
      expect(await made.service.enabledProducts(SHOP)).toEqual(['sales']);
    },
  );

  it.failing(
    'what a business has is read, as identity reads it to authorise',
    async () => {
      const made = world();
      await made.service.setSubscription({
        scope: SHOP,
        items: made.period(['core', 'sales', 'inventory']),
      });
      const read = await made.insideTheShop(async () => ({
        enabled: await made.service.enabledProducts(SHOP),
        standings: (await made.service.entitlements({ scope: SHOP })).map(
          (each) => `${each.product} ${each.standing}`,
        ),
        users: await made.service.usage({
          scope: SHOP,
          meter: 'users',
          used: 7,
        }),
        access: await errorOf(() =>
          made.service.assertAccess({
            scope: SHOP,
            product: 'hr',
            mode: 'write',
          }),
        ),
      }));
      // Whatever order they come in: that is the domain's to say.
      expect([...read.enabled].sort()).toEqual(['inventory', 'sales']);
      expect([...read.standings].sort()).toEqual([
        'core ACTIVE',
        'inventory ACTIVE',
        'sales ACTIVE',
      ]);
      expect(read.users).toMatchObject({ included: 5, extra: 2 });
      expect(read.access).toBe(ENTITLEMENT_ERRORS.PRODUCT_NOT_ENABLED);
    },
  );

  it.failing(
    'HK’s own policy is the one applied there, not the default',
    async () => {
      const made = world();
      await made.service.setSubscription({
        scope: SHOP,
        items: made.period(['core', 'sales']),
      });
      // Ten days after the period ended: past the default grace of 7 days.
      made.clock.set(addDays(NOW, 40));
      const standings = () =>
        made.insideTheShop(async () =>
          (await made.service.entitlements({ scope: SHOP })).map(
            (each) => `${each.product} ${each.standing}`,
          ),
        );
      // `core` never lapses; what a business pays for does.
      expect(await standings()).toEqual(['core ACTIVE', 'sales READ_ONLY']);
      // HK gives 14 days of grace: the same business is overdue, not read-only.
      await made.service.setPolicy({
        staff: support,
        graceDays: 14,
        readOnlyDays: 90,
        version: 0,
      });
      expect(await standings()).toEqual(['core ACTIVE', 'sales OVERDUE']);
    },
  );

  it.failing(
    'what was written is undone with the caller’s work when that fails afterwards',
    async () => {
      const made = world();
      expect(
        await errorOf(() =>
          made.insideTheShop(async () => {
            await made.service.startTrial({
              scope: SHOP,
              product: 'core',
              days: 30,
              included: {},
            });
            await made.service.setSubscription({
              scope: SHOP,
              items: made.period(['sales']),
            });
            // The subscription could not be saved, or the charge not marked paid.
            throw new Error('the caller failed');
          }),
        ),
      ).toBe('the caller failed');
      expect(await made.claims()).toEqual([]);
      // The trial was never used: it can be started again.
      await made.insideTheShop(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'core',
          days: 30,
          included: {},
        }),
      );
      expect(await made.claims()).toEqual(['TRIAL core']);
    },
  );
});
