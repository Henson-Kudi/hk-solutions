import { PLATFORM_PERMISSIONS } from '@hk/contracts/permissions';
import {
  ADMIN_ROUTES,
  STAFF_PREFIX,
  type AdminRouteKind,
} from './admin-gateway';
import {
  CORE_STAFF_ROUTES,
  staffChangeRequest,
  staffCreateRoleRequest,
  staffInviteRequest,
  staffInviteSent,
  staffUpdateRoleRequest,
} from './staff';

/** The kind the admin gateway gives a path: its longest prefix's. */
const kindOf = (path: string): AdminRouteKind | undefined =>
  ADMIN_ROUTES.filter((route) => `${path}/`.startsWith(`${route.prefix}/`))
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .at(0)?.kind;

const PUBLIC: readonly (keyof typeof CORE_STAFF_ROUTES)[] = [
  'signIn',
  'finishSignIn',
  'refresh',
  'signOut',
  'openInvite',
  'acceptInvite',
];

describe('the routes of HK staff (ADR 0122)', () => {
  it('are all under /staff', () => {
    for (const route of Object.values(CORE_STAFF_ROUTES)) {
      expect(`${route}/`.startsWith(`${STAFF_PREFIX}/`)).toBe(true);
    }
  });

  it('are staff-public only for signing in and joining, and need a session for the rest', () => {
    for (const [name, route] of Object.entries(CORE_STAFF_ROUTES)) {
      expect([name, kindOf(route)]).toEqual([
        name,
        PUBLIC.includes(name as keyof typeof CORE_STAFF_ROUTES)
          ? 'staff-public'
          : 'staff',
      ]);
    }
  });
});

describe('the requests', () => {
  it('to make a role take every platform permission there is', () => {
    const body = { name: 'Everything', permissions: [...PLATFORM_PERMISSIONS] };
    expect(staffCreateRoleRequest.parse(body)).toEqual(body);
  });

  it('to change a role must change something', () => {
    expect(staffUpdateRoleRequest.safeParse({}).success).toBe(false);
    expect(staffUpdateRoleRequest.parse({ name: 'Support' })).toEqual({
      name: 'Support',
    });
  });

  it('to change a staff member name a role only to give one', () => {
    const roleId = '019400b0-0000-7000-8000-000000000001';
    expect(staffChangeRequest.parse({ change: 'role', roleId })).toEqual({
      change: 'role',
      roleId,
    });
    expect(staffChangeRequest.safeParse({ change: 'role' }).success).toBe(
      false,
    );
    expect(
      staffChangeRequest.safeParse({ change: 'suspend', roleId }).success,
    ).toBe(false);
    expect(staffChangeRequest.safeParse({ change: 'promote' }).success).toBe(
      false,
    );
  });

  it('to invite take English or French, or nothing', () => {
    const body = {
      email: 'bea@example.test',
      name: 'Bea Example',
      roleId: '019400b0-0000-7000-8000-000000000001',
    };
    expect(staffInviteRequest.parse(body)).toEqual(body);
    expect(staffInviteRequest.parse({ ...body, locale: 'fr' })).toMatchObject({
      locale: 'fr',
    });
    expect(
      staffInviteRequest.safeParse({ ...body, locale: 'de' }).success,
    ).toBe(false);
  });
});

describe('the answer to an invitation', () => {
  it('has no room for the link or its token', () => {
    const answer = {
      inviteId: '019400b0-0000-7000-8000-000000000002',
      expiresAt: '2026-12-29T10:00:00.000Z',
      delivery: 'sent',
    };
    expect(staffInviteSent.parse({ ...answer, token: 'secret' })).toEqual(
      answer,
    );
  });
});
