import { isDomainError, type Result } from '@hk/platform/universal';
import {
  DEFAULT_POLICY,
  ENTITLEMENT_ERRORS,
  addDays,
  enabledProductsOf,
  entitlementsOf,
  judgeAccess,
  judgeRequirements,
  parseGrant,
  parseIncluded,
  parsePolicy,
  parseProduct,
  parseTrialDays,
  standingOf,
  usageOf,
  type Claim,
} from './entitlements';

/**
 * What a business may use (ADR 0045). Cases from BizTrack's plan
 * entitlement and quota tests, adapted: no free plan, a grace HK sets,
 * read-only before archived, extras counted and never refused. Every id
 * here is invented.
 */

const END = '2026-03-31T00:00:00.000Z';
const day = (n: number): string => addDays(END, n);

const claim = (overrides: Partial<Claim> = {}): Claim => ({
  id: 'c1',
  product: 'sales',
  source: 'SUBSCRIPTION',
  included: {},
  startsAt: '2026-03-01T00:00:00.000Z',
  endsAt: END,
  reason: null,
  grantedBy: null,
  revokedAt: null,
  revokedBy: null,
  ...overrides,
});

const outcome = <T>(result: Result<T>): T | string => {
  if (result.ok) return result.value;
  const error = result.error;
  return isDomainError(error)
    ? [error.code, error.details?.['field'], error.details?.['reason']]
        .filter(Boolean)
        .join(' ')
    : 'not a domain error';
};

describe('where a claim stands', () => {
  it('gives full use until its end, then the grace, then read-only, then nothing', () => {
    const at = (when: string) => standingOf(claim(), when, DEFAULT_POLICY);
    expect(at('2026-02-28T23:59:59.999Z')).toBeNull();
    expect(at('2026-03-01T00:00:00.000Z')).toBe('ACTIVE');
    expect(at(day(0))).toBe('OVERDUE');
    expect(at('2026-03-30T23:59:59.999Z')).toBe('ACTIVE');
    expect(at(addDays(day(7), -1 / 86_400_000))).toBe('OVERDUE');
    expect(at(day(7))).toBe('READ_ONLY');
    expect(at(addDays(day(97), -1 / 86_400_000))).toBe('READ_ONLY');
    expect(at(day(97))).toBe('ARCHIVED');
  });

  it('calls a running trial TRIAL, and ends it like anything else', () => {
    const trial = claim({ source: 'TRIAL' });
    expect(standingOf(trial, day(-1), DEFAULT_POLICY)).toBe('TRIAL');
    expect(standingOf(trial, day(1), DEFAULT_POLICY)).toBe('OVERDUE');
  });

  it('follows the grace HK sets, including none', () => {
    expect(
      standingOf(claim(), day(0), { graceDays: 0, readOnlyDays: 90 }),
    ).toBe('READ_ONLY');
    expect(
      standingOf(claim(), day(13), { graceDays: 14, readOnlyDays: 90 }),
    ).toBe('OVERDUE');
    expect(
      standingOf(claim(), day(14), { graceDays: 14, readOnlyDays: 0 }),
    ).toBe('ARCHIVED');
  });

  it('gives nothing from the moment it is taken back: no grace', () => {
    const revoked = claim({
      revokedAt: '2026-03-10T00:00:00.000Z',
      revokedBy: 'staff-1',
    });
    expect(
      standingOf(revoked, '2026-03-09T23:59:59.999Z', DEFAULT_POLICY),
    ).toBe('ACTIVE');
    expect(
      standingOf(revoked, '2026-03-10T00:00:00.000Z', DEFAULT_POLICY),
    ).toBeNull();
  });
});

describe('what a business has', () => {
  it('always has core, active, with nothing to end', () => {
    expect(entitlementsOf([], day(0), DEFAULT_POLICY)).toEqual([
      {
        product: 'core',
        standing: 'ACTIVE',
        endsAt: null,
        nextChangeAt: null,
        included: {},
      },
    ]);
  });

  it('says when each step comes', () => {
    const of = (when: string) =>
      entitlementsOf([claim()], when, DEFAULT_POLICY).find(
        (each) => each.product === 'sales',
      );
    expect(of(day(-1))).toMatchObject({
      standing: 'ACTIVE',
      endsAt: END,
      nextChangeAt: END,
    });
    expect(of(day(1))).toMatchObject({
      standing: 'OVERDUE',
      endsAt: END,
      nextChangeAt: day(7),
    });
    expect(of(day(8))).toMatchObject({
      standing: 'READ_ONLY',
      nextChangeAt: day(97),
      included: {},
    });
    expect(of(day(98))).toMatchObject({
      standing: 'ARCHIVED',
      nextChangeAt: null,
    });
  });

  it('takes the best of a product’s claims: paid beats a trial, a grant covers a lapsed subscription', () => {
    const paidAndTrial = entitlementsOf(
      [
        claim({ id: 't', source: 'TRIAL', endsAt: day(20) }),
        claim({ id: 's' }),
      ],
      day(-1),
      DEFAULT_POLICY,
    );
    expect(paidAndTrial.find((each) => each.product === 'sales')).toMatchObject(
      { standing: 'ACTIVE', endsAt: day(20) },
    );
    const lapsedWithGrant = entitlementsOf(
      [
        claim({ id: 's' }),
        claim({
          id: 'g',
          source: 'GRANT',
          startsAt: day(-5),
          endsAt: day(60),
          reason: 'Pilot customer',
        }),
      ],
      day(30),
      DEFAULT_POLICY,
    );
    expect(
      lapsedWithGrant.find((each) => each.product === 'sales'),
    ).toMatchObject({ standing: 'ACTIVE', endsAt: day(60) });
  });

  it('lists the products fully usable, without core, read-only or archived ones', () => {
    const entitlements = entitlementsOf(
      [
        claim({ id: '1', product: 'sales' }),
        claim({ id: '2', product: 'inventory', source: 'TRIAL' }),
        claim({ id: '3', product: 'payroll', endsAt: day(-3) }),
        claim({ id: '4', product: 'hr', endsAt: day(-30) }),
        claim({ id: '5', product: 'crm', endsAt: day(-200) }),
      ],
      day(-1),
      DEFAULT_POLICY,
    );
    expect(entitlements.map((each) => [each.product, each.standing])).toEqual([
      ['core', 'ACTIVE'],
      ['crm', 'ARCHIVED'],
      ['hr', 'READ_ONLY'],
      ['inventory', 'TRIAL'],
      ['payroll', 'OVERDUE'],
      ['sales', 'ACTIVE'],
    ]);
    expect(enabledProductsOf(entitlements)).toEqual([
      'inventory',
      'payroll',
      'sales',
    ]);
  });
});

describe('what is included', () => {
  const base = claim({
    id: 's',
    product: 'core',
    included: { users: 5, branches: 1 },
  });

  it('is the largest of the subscription and the trial, plus every grant', () => {
    const entitlements = entitlementsOf(
      [
        base,
        claim({
          id: 't',
          product: 'core',
          source: 'TRIAL',
          included: { users: 3, branches: 2 },
        }),
        claim({
          id: 'g1',
          product: 'core',
          source: 'GRANT',
          included: { users: 2 },
        }),
        claim({
          id: 'g2',
          product: 'core',
          source: 'GRANT',
          included: { users: 1, warehouses: 1 },
        }),
      ],
      day(-1),
      DEFAULT_POLICY,
    );
    expect(entitlements[0]).toMatchObject({
      product: 'core',
      included: { users: 8, branches: 2, warehouses: 1 },
    });
  });

  it('counts only claims still usable: a lapsed one includes nothing', () => {
    const entitlements = entitlementsOf(
      [
        base,
        claim({
          id: 'g',
          product: 'core',
          source: 'GRANT',
          included: { users: 10 },
          endsAt: day(-30),
        }),
      ],
      day(-1),
      DEFAULT_POLICY,
    );
    expect(entitlements[0]?.included).toEqual({ users: 5, branches: 1 });
  });

  it('includes nothing once a product is read-only', () => {
    const inventory = entitlementsOf(
      [claim({ id: 'i', product: 'inventory', included: { warehouses: 2 } })],
      day(30),
      DEFAULT_POLICY,
    ).find((each) => each.product === 'inventory');
    expect(inventory?.standing).toBe('READ_ONLY');
    // Exactly empty: toMatchObject would accept any quantities here.
    expect(inventory?.included).toEqual({});
  });

  it('keeps counting through the grace', () => {
    expect(entitlementsOf([base], day(3), DEFAULT_POLICY)[0]?.included).toEqual(
      { users: 5, branches: 1 },
    );
  });
});

describe('going past what is included', () => {
  const entitlements = entitlementsOf(
    [
      claim({ id: 'c', product: 'core', included: { users: 5 } }),
      claim({ id: 'i', product: 'inventory', included: { warehouses: 2 } }),
      claim({ id: 'p', product: 'pos', included: { users: 1 } }),
    ],
    day(-1),
    DEFAULT_POLICY,
  );

  it('is never refused: the extras are counted, to be charged', () => {
    expect(usageOf(entitlements, 'warehouses', 2)).toEqual({
      meter: 'warehouses',
      included: 2,
      used: 2,
      extra: 0,
    });
    expect(usageOf(entitlements, 'warehouses', 4)).toEqual({
      meter: 'warehouses',
      included: 2,
      used: 4,
      extra: 2,
    });
  });

  it('counts no extra below what is included', () => {
    expect(usageOf(entitlements, 'warehouses', 1)).toMatchObject({
      included: 2,
      extra: 0,
    });
    expect(usageOf(entitlements, 'warehouses', 0)).toMatchObject({ extra: 0 });
  });

  it('adds what every product includes of a meter', () => {
    expect(usageOf(entitlements, 'users', 7)).toEqual({
      meter: 'users',
      included: 6,
      used: 7,
      extra: 1,
    });
  });

  it('counts nothing for a meter no claim mentions', () => {
    expect(usageOf(entitlements, 'employees', 40)).toEqual({
      meter: 'employees',
      included: null,
      used: 40,
      extra: 0,
    });
  });
});

describe('using a product', () => {
  const entitlements = entitlementsOf(
    [
      claim({ id: '1', product: 'sales' }),
      claim({ id: '2', product: 'payroll', endsAt: day(-3) }),
      claim({ id: '3', product: 'hr', endsAt: day(-30) }),
      claim({ id: '4', product: 'crm', endsAt: day(-200) }),
    ],
    day(-1),
    DEFAULT_POLICY,
  );

  it('is allowed while it is active, on trial or overdue, and always for core', () => {
    for (const product of ['core', 'sales', 'payroll'] as const) {
      expect(outcome(judgeAccess(entitlements, product, 'write'))).toBe(true);
    }
  });

  it('is reading only while it is read-only', () => {
    expect(outcome(judgeAccess(entitlements, 'hr', 'read'))).toBe(true);
    expect(outcome(judgeAccess(entitlements, 'hr', 'write'))).toBe(
      ENTITLEMENT_ERRORS.PRODUCT_READ_ONLY,
    );
  });

  it('is refused once archived, or never had', () => {
    for (const product of ['crm', 'pos'] as const) {
      for (const mode of ['read', 'write'] as const) {
        expect(outcome(judgeAccess(entitlements, product, mode))).toBe(
          ENTITLEMENT_ERRORS.PRODUCT_NOT_ENABLED,
        );
      }
    }
  });
});

describe('a product that needs another', () => {
  it('may be had only with what it needs', () => {
    expect(outcome(judgeRequirements([], 'sales'))).toBe(true);
    expect(outcome(judgeRequirements([], 'core'))).toBe(true);
    expect(outcome(judgeRequirements(['hr'], 'payroll'))).toBe(true);
    expect(outcome(judgeRequirements([], 'payroll'))).toBe(
      ENTITLEMENT_ERRORS.REQUIREMENT_MISSING,
    );
    expect(outcome(judgeRequirements(['sales'], 'pos'))).toBe(
      ENTITLEMENT_ERRORS.REQUIREMENT_MISSING,
    );
    expect(outcome(judgeRequirements(['sales', 'inventory'], 'pos'))).toBe(
      true,
    );
    // Either of two will do.
    expect(outcome(judgeRequirements(['purchases'], 'inventory'))).toBe(true);
  });
});

describe('what staff and billing give', () => {
  const NOW = '2026-03-15T09:00:00.000Z';

  it('a policy of whole days within bounds', () => {
    expect(outcome(parsePolicy({ graceDays: 0, readOnlyDays: 90 }))).toEqual({
      graceDays: 0,
      readOnlyDays: 90,
    });
    expect(outcome(parsePolicy({ graceDays: 90, readOnlyDays: 730 }))).toEqual({
      graceDays: 90,
      readOnlyDays: 730,
    });
    for (const graceDays of [-1, 91, 1.5, '7']) {
      expect(outcome(parsePolicy({ graceDays, readOnlyDays: 90 }))).toBe(
        `${ENTITLEMENT_ERRORS.FIELD_INVALID} graceDays invalid`,
      );
    }
    expect(outcome(parsePolicy({ graceDays: 7, readOnlyDays: 731 }))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} readOnlyDays invalid`,
    );
  });

  it('a product HK sells, or core', () => {
    expect(outcome(parseProduct('pos'))).toBe('pos');
    expect(outcome(parseProduct('core'))).toBe('core');
    expect(outcome(parseProduct('billing'))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} product invalid`,
    );
  });

  it('included quantities: named meters, whole numbers from zero', () => {
    expect(outcome(parseIncluded({ users: 5, warehouses: 0 }))).toEqual({
      users: 5,
      warehouses: 0,
    });
    expect(outcome(parseIncluded({}))).toEqual({});
    expect(outcome(parseIncluded({ Users: 5 }))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} included meter_invalid`,
    );
    for (const quantity of [-1, 2.5, '5', 1_000_001]) {
      expect(outcome(parseIncluded({ users: quantity }))).toBe(
        `${ENTITLEMENT_ERRORS.FIELD_INVALID} included quantity_invalid`,
      );
    }
    for (const value of [null, [], 'users']) {
      expect(outcome(parseIncluded(value))).toBe(
        `${ENTITLEMENT_ERRORS.FIELD_INVALID} included invalid`,
      );
    }
  });

  it('a trial of 1 to 366 days', () => {
    expect(outcome(parseTrialDays(30))).toBe(30);
    for (const days of [0, 367, 1.5, '30']) {
      expect(outcome(parseTrialDays(days))).toBe(
        `${ENTITLEMENT_ERRORS.FIELD_INVALID} days invalid`,
      );
    }
  });

  it('a grant with a reason, ending within a year', () => {
    expect(
      outcome(
        parseGrant(
          {
            reason: '  Pilot customer in Douala ',
            endsAt: '2026-06-15T09:00:00+01:00',
          },
          NOW,
        ),
      ),
    ).toEqual({
      reason: 'Pilot customer in Douala',
      endsAt: '2026-06-15T08:00:00.000Z',
    });
    expect(
      outcome(parseGrant({ reason: 'Pilot', endsAt: addDays(NOW, 30) }, NOW)),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} reason too_short`);
    expect(
      outcome(
        parseGrant({ reason: 'x'.repeat(501), endsAt: addDays(NOW, 30) }, NOW),
      ),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} reason too_long`);
    const reason = 'Pilot customer in Douala';
    expect(outcome(parseGrant({ reason, endsAt: null }, NOW))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt required`,
    );
    expect(outcome(parseGrant({ reason, endsAt: 'soon' }, NOW))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt required`,
    );
    expect(outcome(parseGrant({ reason, endsAt: NOW }, NOW))).toBe(
      `${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt in_the_past`,
    );
    expect(
      outcome(parseGrant({ reason, endsAt: addDays(NOW, 367) }, NOW)),
    ).toBe(`${ENTITLEMENT_ERRORS.FIELD_INVALID} endsAt too_far`);
    expect(
      outcome(parseGrant({ reason, endsAt: addDays(NOW, 366) }, NOW)),
    ).toMatchObject({ endsAt: addDays(NOW, 366) });
  });
});
