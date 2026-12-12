import { ENTITLEMENT_ERRORS, addDays } from '@hk/core/entitlements/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  ENTITLEMENTS_PARITY_TRANSCRIPT,
  claimRepositoryConformance,
  policyStoreConformance,
  runEntitlementsParityScenario,
} from './conformance';
import {
  ENTITLEMENT_USE_CASES,
  STAFF_PERMISSIONS,
  createEntitlements,
} from './entitlements';
import {
  createFixedEntitlementsClock,
  createInMemoryEntitlementsStore,
  createRecordingEntitlementsAudit,
} from './in-memory';
import type { BusinessScope, StaffActor } from './ports';

/**
 * What a business may use, through its use cases (ADR 0045). Every id
 * and reason here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const NOW = '2026-03-15T09:00:00.000Z';

const support: StaffActor = {
  staffId: id(0x5a1),
  permissions: [
    STAFF_PERMISSIONS.grant,
    STAFF_PERMISSIONS.viewClaims,
    STAFF_PERMISSIONS.setPolicy,
  ],
};
const intern: StaffActor = { staffId: id(0x5a2), permissions: [] };

const world = () => {
  const store = createInMemoryEntitlementsStore();
  const clock = createFixedEntitlementsClock(NOW);
  const audit = createRecordingEntitlementsAudit();
  const service = createEntitlements({
    ...store,
    clock,
    newId: sequentialIds(0x9),
    audit,
  });
  const subscribe = (
    products: readonly string[],
    endsAt = addDays(NOW, 30),
    scope = SHOP,
  ) =>
    service.setSubscription({
      scope,
      items: products.map((product) => ({
        product,
        included: product === 'core' ? { users: 5 } : {},
        startsAt: NOW,
        endsAt,
      })),
    });
  const standings = async (scope = SHOP) =>
    Object.fromEntries(
      (await service.entitlements({ scope })).map((each) => [
        each.product,
        each.standing,
      ]),
    );
  return { store, clock, audit, service, subscribe, standings };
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
    ...claimRepositoryConformance,
    ...policyStoreConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryEntitlementsStore()));
  }

  it('answers what a device asks as every other storage does', async () => {
    expect(
      await runEntitlementsParityScenario(createInMemoryEntitlementsStore()),
    ).toEqual(ENTITLEMENTS_PARITY_TRANSCRIPT);
  });
});

describe('the entitlement use cases', () => {
  it('read offline; every change needs the server', () => {
    expect(
      Object.entries(ENTITLEMENT_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['entitlements', 'assertAccess', 'usage']);
  });
});

describe('a new business', () => {
  it('has core and nothing else', async () => {
    const made = world();
    expect(await made.standings()).toEqual({ core: 'ACTIVE' });
    expect(await made.service.enabledProducts(SHOP)).toEqual([]);
    await made.service.assertAccess({
      scope: SHOP,
      product: 'core',
      mode: 'write',
    });
    expect(
      await errorOf(() =>
        made.service.assertAccess({
          scope: SHOP,
          product: 'sales',
          mode: 'read',
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.PRODUCT_NOT_ENABLED);
  });
});

describe('a subscription', () => {
  it('gives its products until the period ends, then the grace, then read-only', async () => {
    const made = world();
    await made.subscribe(['core', 'sales', 'inventory']);
    expect(await made.service.enabledProducts(SHOP)).toEqual([
      'inventory',
      'sales',
    ]);
    made.clock.set(addDays(NOW, 33));
    expect(await made.standings()).toMatchObject({
      sales: 'OVERDUE',
      inventory: 'OVERDUE',
    });
    await made.service.assertAccess({
      scope: SHOP,
      product: 'sales',
      mode: 'write',
    });
    made.clock.set(addDays(NOW, 38));
    expect(await made.standings()).toMatchObject({
      core: 'ACTIVE',
      sales: 'READ_ONLY',
    });
    expect(await made.service.enabledProducts(SHOP)).toEqual([]);
  });

  it('renewed, keeps one claim per product and counts from the old period’s end', async () => {
    const made = world();
    const [first] = await made.subscribe(['sales']);
    const oldEnd = addDays(NOW, 30);
    // Paid on the fifth overdue day: the new period began when the old one ended.
    made.clock.set(addDays(oldEnd, 5));
    const [renewed] = await made.service.setSubscription({
      scope: SHOP,
      items: [
        {
          product: 'sales',
          included: {},
          startsAt: oldEnd,
          endsAt: addDays(oldEnd, 30),
        },
      ],
    });
    expect(renewed).toMatchObject({
      id: first?.id,
      startsAt: oldEnd,
      endsAt: addDays(oldEnd, 30),
    });
    expect(
      (await made.service.entitlements({ scope: SHOP })).find(
        (each) => each.product === 'sales',
      ),
    ).toMatchObject({
      standing: 'ACTIVE',
      endsAt: addDays(oldEnd, 30),
    });
    expect(
      await made.service.listClaims({ staff: support, scope: SHOP }),
    ).toHaveLength(1);
  });

  it('leaves a product it no longer names to run to its own end', async () => {
    const made = world();
    await made.subscribe(['sales', 'purchases']);
    await made.subscribe(['sales'], addDays(NOW, 60));
    made.clock.set(addDays(NOW, 31));
    expect(await made.standings()).toMatchObject({
      sales: 'ACTIVE',
      purchases: 'OVERDUE',
    });
  });

  it('must hold together: a product needs what it needs', async () => {
    const made = world();
    expect(await errorOf(() => made.subscribe(['pos']))).toBe(
      ENTITLEMENT_ERRORS.REQUIREMENT_MISSING,
    );
    expect(await errorOf(() => made.subscribe(['pos', 'sales']))).toBe(
      ENTITLEMENT_ERRORS.REQUIREMENT_MISSING,
    );
    await made.subscribe(['pos', 'sales', 'inventory']);
    expect(await made.service.enabledProducts(SHOP)).toEqual([
      'inventory',
      'pos',
      'sales',
    ]);
    // Nothing of a refused subscription was kept.
    expect(await made.standings(DEPOT)).toEqual({ core: 'ACTIVE' });
  });

  it('is refused for a product HK does not sell, a period that ends before it starts, or a product named twice', async () => {
    const made = world();
    const item = {
      product: 'sales',
      included: {},
      startsAt: NOW,
      endsAt: addDays(NOW, 30),
    };
    const set = (items: (typeof item)[]) =>
      made.service.setSubscription({ scope: SHOP, items });
    expect(await errorOf(() => set([{ ...item, product: 'billing' }]))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} product invalid`,
    );
    expect(await errorOf(() => set([{ ...item, endsAt: NOW }]))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt before_start`,
    );
    expect(await errorOf(() => set([{ ...item, startsAt: 'soon' }]))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} startsAt invalid`,
    );
    expect(await errorOf(() => set([item, item]))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} items repeated`,
    );
    expect(await made.standings()).toEqual({ core: 'ACTIVE' });
  });
});

/**
 * ⚑ Money path (ADR 0102). Written before the code and merged marked
 * `it.failing`: the implementation PR turns each into `it` and changes
 * nothing else in them.
 */
describe('the next period, paid before it starts', () => {
  const END = addDays(NOW, 30);
  const next = (products: readonly string[], startsAt = END) => ({
    scope: SHOP,
    items: products.map((product) => ({
      product,
      included: product === 'core' ? { users: 5 } : {},
      startsAt,
      endsAt: addDays(startsAt, 30),
    })),
  });

  it('extends what the business has: nothing stops meanwhile', async () => {
    const made = world();
    const [, first] = await made.subscribe(['core', 'sales']);
    made.clock.set(addDays(NOW, 28));
    const before = await made.service.entitlements({ scope: SHOP });
    const [, renewed] = await made.service.setSubscription(
      next(['core', 'sales']),
    );
    expect(renewed).toMatchObject({
      id: first?.id,
      startsAt: NOW,
      endsAt: addDays(END, 30),
    });
    // The same standing and the same included, to a later end.
    expect(await made.service.entitlements({ scope: SHOP })).toEqual(
      before.map((each) =>
        each.product === 'core'
          ? each
          : {
              ...each,
              endsAt: addDays(END, 30),
              nextChangeAt: addDays(END, 30),
            },
      ),
    );
    expect(await made.service.enabledProducts(SHOP)).toEqual(['sales']);
  });

  // Already so, and to stay so.
  it('gives a product it did not have from the start of that period', async () => {
    const made = world();
    await made.subscribe(['sales']);
    made.clock.set(addDays(NOW, 28));
    await made.service.setSubscription(next(['purchases']));
    expect(await made.standings()).toEqual({ core: 'ACTIVE', sales: 'ACTIVE' });
    made.clock.set(END);
    expect(await made.standings()).toMatchObject({ purchases: 'ACTIVE' });
  });

  it('does not give the days between, when the next period starts later', async () => {
    const made = world();
    await made.subscribe(['sales']);
    made.clock.set(addDays(NOW, 28));
    const later = addDays(END, 5);
    const [renewed] = await made.service.setSubscription(
      next(['sales'], later),
    );
    expect(renewed).toMatchObject({ startsAt: later });
  });

  it('does not fill a gap: after a restart it counts from the restart', async () => {
    const made = world();
    await made.subscribe(['sales']);
    const restart = addDays(END, 60);
    made.clock.set(restart);
    const [restarted] = await made.service.setSubscription(
      next(['sales'], restart),
    );
    expect(restarted).toMatchObject({ startsAt: restart });
  });
});

describe('a trial', () => {
  it('gives a product from now for its days', async () => {
    const made = world();
    const trial = await made.service.startTrial({
      scope: SHOP,
      product: 'sales',
      days: 30,
      included: {},
    });
    expect(trial).toMatchObject({
      source: 'TRIAL',
      startsAt: NOW,
      endsAt: addDays(NOW, 30),
    });
    expect(await made.standings()).toMatchObject({ sales: 'TRIAL' });
  });

  it('is had once per product: not again when it ended, not while the product is paid for', async () => {
    const made = world();
    await made.service.startTrial({
      scope: SHOP,
      product: 'sales',
      days: 30,
      included: {},
    });
    made.clock.set(addDays(NOW, 200));
    expect(
      await errorOf(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'sales',
          days: 30,
          included: {},
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED);
    await made.subscribe(['purchases'], addDays(NOW, 230));
    expect(
      await errorOf(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'purchases',
          days: 30,
          included: {},
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.ALREADY_ENABLED);
    // Another product, and another business, each have their own.
    await made.service.startTrial({
      scope: SHOP,
      product: 'hr',
      days: 30,
      included: {},
    });
    await made.service.startTrial({
      scope: DEPOT,
      product: 'sales',
      days: 30,
      included: {},
    });
  });

  it('asked again while it runs, says the trial was used, not that the product is enabled', async () => {
    const made = world();
    await made.service.startTrial({
      scope: SHOP,
      product: 'sales',
      days: 30,
      included: {},
    });
    expect(
      await errorOf(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'sales',
          days: 30,
          included: {},
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED);
  });

  it('needs what the product needs', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'payroll',
          days: 30,
          included: {},
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.REQUIREMENT_MISSING);
    await made.service.startTrial({
      scope: SHOP,
      product: 'hr',
      days: 30,
      included: {},
    });
    await made.service.startTrial({
      scope: SHOP,
      product: 'payroll',
      days: 30,
      included: { employees: 10 },
    });
  });

  it('is refused for days or quantities it cannot read', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'sales',
          days: 0,
          included: {},
        }),
      ),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} days invalid`);
    expect(
      await errorOf(() =>
        made.service.startTrial({
          scope: SHOP,
          product: 'sales',
          days: 30,
          included: { users: -1 },
        }),
      ),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} included quantity_invalid`);
  });
});

describe('going past what is included', () => {
  it('is allowed and counted, with what a grant adds', async () => {
    const made = world();
    await made.subscribe(['core']);
    expect(
      await made.service.usage({ scope: SHOP, meter: 'users', used: 7 }),
    ).toEqual({ meter: 'users', included: 5, used: 7, extra: 2 });
    await made.service.grant({
      staff: support,
      scope: SHOP,
      product: 'core',
      included: { users: 2 },
      reason: 'Outage credit, March',
      endsAt: addDays(NOW, 30),
    });
    expect(
      await made.service.usage({ scope: SHOP, meter: 'users', used: 7 }),
    ).toMatchObject({ included: 7, extra: 0 });
    expect(
      await errorOf(() =>
        made.service.usage({ scope: SHOP, meter: 'users', used: -1 }),
      ),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} used invalid`);
  });
});

describe('a grant', () => {
  const grantOf = (
    made: ReturnType<typeof world>,
    staff = support,
    change: Record<string, unknown> = {},
  ) =>
    made.service.grant({
      staff,
      scope: SHOP,
      product: 'sales',
      included: {},
      reason: 'Pilot customer in Douala',
      endsAt: addDays(NOW, 90),
      ...change,
    });

  it('gives a product with its reason, who gave it and its end', async () => {
    const made = world();
    const grant = await grantOf(made);
    expect(grant).toMatchObject({
      source: 'GRANT',
      reason: 'Pilot customer in Douala',
      grantedBy: support.staffId,
      startsAt: NOW,
      endsAt: addDays(NOW, 90),
    });
    expect(await made.standings()).toMatchObject({ sales: 'ACTIVE' });
    expect(made.audit.events).toEqual([
      expect.objectContaining({
        scope: SHOP,
        staffId: support.staffId,
        action: 'create',
        details: expect.objectContaining({
          source: 'GRANT',
          reason: 'Pilot customer in Douala',
        }),
      }),
    ]);
  });

  it('needs the staff permission, a reason, an end within a year, and what the product needs', async () => {
    const made = world();
    expect(await errorOf(() => grantOf(made, intern))).toBe(
      ENTITLEMENT_ERRORS.ACCESS_DENIED,
    );
    expect(await errorOf(() => grantOf(made, support, { reason: 'ok' }))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} reason too_short`,
    );
    expect(await errorOf(() => grantOf(made, support, { endsAt: null }))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt required`,
    );
    expect(
      await errorOf(() =>
        grantOf(made, support, { endsAt: addDays(NOW, 400) }),
      ),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt too_far`);
    expect(
      await errorOf(() => grantOf(made, support, { product: 'pos' })),
    ).toBe(ENTITLEMENT_ERRORS.REQUIREMENT_MISSING);
    expect(await made.standings()).toEqual({ core: 'ACTIVE' });
  });

  it('outlives a subscription that lapsed', async () => {
    const made = world();
    await made.subscribe(['sales'], addDays(NOW, 10));
    await grantOf(made);
    made.clock.set(addDays(NOW, 40));
    expect(await made.standings()).toMatchObject({ sales: 'ACTIVE' });
  });

  it('taken back, stops at once and stays in the history', async () => {
    const made = world();
    const grant = await grantOf(made);
    made.clock.set(addDays(NOW, 5));
    expect(
      await errorOf(() =>
        made.service.revokeGrant({
          staff: intern,
          scope: SHOP,
          claimId: grant.id,
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.ACCESS_DENIED);
    const revoked = await made.service.revokeGrant({
      staff: support,
      scope: SHOP,
      claimId: grant.id,
    });
    expect(revoked).toMatchObject({
      revokedAt: addDays(NOW, 5),
      revokedBy: support.staffId,
    });
    expect(await made.standings()).toEqual({ core: 'ACTIVE' });
    made.clock.set(addDays(NOW, 6));
    expect(
      await made.service.revokeGrant({
        staff: support,
        scope: SHOP,
        claimId: grant.id,
      }),
    ).toEqual(revoked);
    expect(
      await made.service.listClaims({ staff: support, scope: SHOP }),
    ).toEqual([revoked]);
    expect(made.audit.events).toHaveLength(2);
  });

  it('is the only kind staff take back: a subscription is billing’s', async () => {
    const made = world();
    const [subscription] = await made.subscribe(['sales']);
    expect(
      await errorOf(() =>
        made.service.revokeGrant({
          staff: support,
          scope: SHOP,
          claimId: subscription?.id ?? '',
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.CLAIM_NOT_FOUND);
    expect(
      await errorOf(() =>
        made.service.revokeGrant({
          staff: support,
          scope: DEPOT,
          claimId: subscription?.id ?? '',
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.CLAIM_NOT_FOUND);
    expect(
      await errorOf(() =>
        made.service.listClaims({ staff: intern, scope: SHOP }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.ACCESS_DENIED);
  });
});

describe('the grace HK sets', () => {
  it('is 7 days and 90 until staff change it, for every business at once', async () => {
    const made = world();
    expect(await made.service.getPolicy()).toEqual({
      policy: { graceDays: 7, readOnlyDays: 90 },
      version: 0,
    });
    await made.subscribe(['sales'], addDays(NOW, 30));
    made.clock.set(addDays(NOW, 40));
    expect(await made.standings()).toMatchObject({ sales: 'READ_ONLY' });
    const saved = await made.service.setPolicy({
      staff: support,
      graceDays: 14,
      readOnlyDays: 90,
      version: 0,
    });
    expect(saved).toEqual({
      policy: { graceDays: 14, readOnlyDays: 90 },
      version: 1,
    });
    expect(await made.standings()).toMatchObject({ sales: 'OVERDUE' });
  });

  it('is changed by staff with the permission, from the version they saw, and recorded', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.setPolicy({
          staff: intern,
          graceDays: 3,
          readOnlyDays: 90,
          version: 0,
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.ACCESS_DENIED);
    expect(
      await errorOf(() =>
        made.service.setPolicy({
          staff: support,
          graceDays: 91,
          readOnlyDays: 90,
          version: 0,
        }),
      ),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} graceDays invalid`);
    await made.service.setPolicy({
      staff: support,
      graceDays: 3,
      readOnlyDays: 90,
      version: 0,
    });
    expect(
      await errorOf(() =>
        made.service.setPolicy({
          staff: support,
          graceDays: 5,
          readOnlyDays: 90,
          version: 0,
        }),
      ),
    ).toBe(ENTITLEMENT_ERRORS.CHANGED_MEANWHILE);
    await made.service.setPolicy({
      staff: support,
      graceDays: 5,
      readOnlyDays: 90,
      version: 1,
    });
    expect(
      made.audit.events.map((event) => [
        event.scope,
        event.action,
        event.entityType,
        event.details['graceDays'],
        event.details['graceDaysBefore'],
      ]),
    ).toEqual([
      [null, 'create', 'core.entitlement_policy', 3, 7],
      [null, 'update', 'core.entitlement_policy', 5, 3],
    ]);
  });
});
