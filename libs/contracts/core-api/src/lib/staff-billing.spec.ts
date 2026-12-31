import { ADMIN_ROUTES, STAFF_PREFIX } from './admin-gateway';
import {
  CORE_STAFF_BILLING_ROUTES,
  claimView,
  staffGrantRequest,
  staffPriceMoveRequest,
  staffSetPolicyRequest,
  staffSetTaxStandingRequest,
} from './staff-billing';

/** The kind the admin gateway gives a path: its longest prefix's. */
const kindOf = (path: string) =>
  ADMIN_ROUTES.filter((route) => `${path}/`.startsWith(`${route.prefix}/`))
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .at(0)?.kind;

describe('the billing and entitlement routes of HK staff (ADR 0125)', () => {
  it('are all under /staff, and each needs a staff session', () => {
    for (const route of Object.values(CORE_STAFF_BILLING_ROUTES)) {
      expect(`${route}/`.startsWith(`${STAFF_PREFIX}/`)).toBe(true);
      expect([route, kindOf(route)]).toEqual([route, 'staff']);
    }
  });

  it('name the tenant and the business of each route on one business', () => {
    const { claims, grants, grant, priceMoves } = CORE_STAFF_BILLING_ROUTES;
    for (const route of [claims, grants, grant, priceMoves]) {
      expect(route).toMatch(
        /^\/staff\/tenants\/:tenantId\/businesses\/:businessId\//,
      );
    }
  });

  it('take a grant as sent, and nothing else', () => {
    const grant = {
      product: 'sales',
      included: { users: 2 },
      reason: 'Pilot customer in Douala',
      endsAt: '2027-02-01T00:00:00.000Z',
    };
    expect(staffGrantRequest.parse(grant)).toEqual(grant);
    expect(() =>
      staffGrantRequest.parse({ ...grant, grantedBy: 'someone' }),
    ).toThrow();
    expect(() =>
      staffGrantRequest.parse({ ...grant, included: { users: -1 } }),
    ).toThrow();
    expect(() => staffGrantRequest.parse({ ...grant, reason: '' })).toThrow();
  });

  it('take a move and a policy as sent', () => {
    expect(
      staffPriceMoveRequest.parse({
        priceBookId: 'cm-2',
        from: '2027-03-01T00:00:00.000Z',
      }),
    ).toEqual({ priceBookId: 'cm-2', from: '2027-03-01T00:00:00.000Z' });
    expect(
      staffSetPolicyRequest.parse({
        graceDays: 7,
        readOnlyDays: 30,
        version: 0,
      }),
    ).toEqual({ graceDays: 7, readOnlyDays: 30, version: 0 });
    expect(() =>
      staffSetPolicyRequest.parse({
        graceDays: 7,
        readOnlyDays: 30,
        version: -1,
      }),
    ).toThrow();
    expect(() =>
      staffSetPolicyRequest.parse({
        graceDays: 1.5,
        readOnlyDays: 30,
        version: 0,
      }),
    ).toThrow();
  });

  it('show a claim as core keeps it', () => {
    const claim = {
      id: '0194a000-0000-7000-8000-000000000001',
      product: 'sales',
      source: 'GRANT',
      included: {},
      startsAt: '2027-01-01T00:00:00.000Z',
      endsAt: '2027-02-01T00:00:00.000Z',
      reason: 'Pilot customer in Douala',
      grantedBy: '0194a000-0000-7000-8000-0000000000a1',
      revokedAt: null,
      revokedBy: null,
    };
    expect(claimView.parse(claim)).toEqual(claim);
  });

  it('take a tax standing as sent: a known kind, the number and the date optional (ADR 0127)', () => {
    expect(staffSetTaxStandingRequest.parse({ kind: 'not_liable' })).toEqual({
      kind: 'not_liable',
    });
    const registered = {
      kind: 'by_customer',
      taxNumber: 'P099912345678Z', // invented
      from: '2027-03-01T00:00:00.000Z',
    };
    expect(staffSetTaxStandingRequest.parse(registered)).toEqual(registered);
    expect(
      staffSetTaxStandingRequest.safeParse({ kind: 'exempt' }).success,
    ).toBe(false);
    expect(
      staffSetTaxStandingRequest.safeParse({
        kind: 'not_liable',
        rate: '0.1925',
      }).success,
    ).toBe(false);
  });
});
