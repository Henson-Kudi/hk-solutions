import {
  ADMIN_GATEWAY_SCOPES,
  ADMIN_GATEWAY_FORWARD_SCOPE,
  ADMIN_ROUTES,
  STAFF_PREFIX,
  authenticateStaffRequest,
  authenticatedStaff,
} from './admin-gateway';
import {
  CORE_PUBLIC_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
} from './gateway';

const underStaff = (prefix: string): boolean =>
  prefix === STAFF_PREFIX || prefix.startsWith(`${STAFF_PREFIX}/`);

describe('the admin gateway’s contract (ADR 0121)', () => {
  it('has every route of the admin gateway under /staff, and none of the merchant gateway’s', () => {
    expect(ADMIN_ROUTES.every(({ prefix }) => underStaff(prefix))).toBe(true);
    expect(
      CORE_PUBLIC_ROUTES.filter(({ prefix }) => underStaff(prefix)),
    ).toEqual([]);
  });

  it('needs a staff session everywhere under /staff, except signing in and joining', () => {
    expect(
      ADMIN_ROUTES.filter(({ kind }) => kind === 'staff-public').map(
        ({ prefix }) => prefix,
      ),
    ).toEqual(['/staff/auth', '/staff/join']);
    expect(ADMIN_ROUTES).toContainEqual({ prefix: '/staff', kind: 'staff' });
  });

  it('shares no scope with the merchant gateway', () => {
    const admin = [
      ...Object.values(ADMIN_GATEWAY_SCOPES),
      ADMIN_GATEWAY_FORWARD_SCOPE,
    ];
    const merchant = [...Object.values(GATEWAY_SCOPES), GATEWAY_FORWARD_SCOPE];
    expect(admin.filter((scope) => merchant.includes(scope))).toEqual([]);
  });

  it('takes an access token, and nothing else, and answers who and what', () => {
    expect(
      authenticateStaffRequest.safeParse({ accessToken: 'a' }).success,
    ).toBe(true);
    for (const body of [
      {},
      { accessToken: '' },
      { accessToken: 'a'.repeat(513) },
      { accessToken: 'a', staffId: 'x' },
    ]) {
      expect(authenticateStaffRequest.safeParse(body).success).toBe(false);
    }
    expect(
      authenticatedStaff.safeParse({
        staffId: 'not-a-uuid',
        sessionId: '019400e0-0000-7000-8000-000000000001',
        permissions: [],
      }).success,
    ).toBe(false);
  });
});
