import { PLATFORM_PERMISSIONS } from '@hk/contracts/permissions';
import { STAFF_ERRORS } from './errors';
import {
  HK_ADMIN_ROLE_KEY,
  STAFF_SESSION_RULES,
  inviteExpiry,
  isInviteOpen,
  judgeStaffChange,
  parseStaffEmail,
  parseStaffName,
  parseStaffRoleName,
  parseStaffRolePermissions,
  permissionsBeyond,
  permissionsOfRole,
  staffTokenExpiries,
} from './staff';

const codeOf = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? null : result.error?.code;

describe('a staff member’s details (ADR 0120)', () => {
  it('keeps a work email in lower case, and refuses what is not one', () => {
    expect(parseStaffEmail(' Ada@Example.TEST ')).toEqual({
      ok: true,
      value: 'ada@example.test',
    });
    for (const wrong of ['ada', '', 42, null, 'a@b']) {
      expect(codeOf(parseStaffEmail(wrong))).toBe(STAFF_ERRORS.EMAIL_INVALID);
    }
  });

  it('cleans a name, and wants 2 to 100 characters', () => {
    expect(parseStaffName('  Ada \n Example ')).toEqual({
      ok: true,
      value: 'Ada Example',
    });
    expect(codeOf(parseStaffName('A'))).toBe(STAFF_ERRORS.NAME_INVALID);
    expect(codeOf(parseStaffName('x'.repeat(101)))).toBe(
      STAFF_ERRORS.NAME_INVALID,
    );
  });
});

describe('a staff role', () => {
  it('has a name of 2 to 40 characters', () => {
    expect(parseStaffRoleName(' Support ')).toEqual({
      ok: true,
      value: 'Support',
    });
    expect(codeOf(parseStaffRoleName('x'.repeat(41)))).toBe(
      STAFF_ERRORS.ROLE_NAME_INVALID,
    );
  });

  it('holds platform permissions only, at least one, in the registry’s order', () => {
    expect(
      parseStaffRolePermissions([
        'platform:tenants.view',
        'platform:staff.view',
        'platform:tenants.view',
      ]),
    ).toEqual({
      ok: true,
      value: ['platform:staff.view', 'platform:tenants.view'],
    });
    for (const wrong of [[], 'platform:staff.view', ['invoices:issue'], null]) {
      expect(codeOf(parseStaffRolePermissions(wrong))).toBe(
        STAFF_ERRORS.ROLE_PERMISSION_UNKNOWN,
      );
    }
  });

  it('gives every platform permission when it is the administrator’s', () => {
    expect(
      permissionsOfRole({ key: HK_ADMIN_ROLE_KEY, permissions: [] }),
    ).toEqual([...PLATFORM_PERMISSIONS]);
    expect(
      permissionsOfRole({ key: null, permissions: ['platform:staff.view'] }),
    ).toEqual(['platform:staff.view']);
  });

  it('names what a maker would give beyond what they hold', () => {
    expect(
      permissionsBeyond(
        ['platform:staff.view'],
        ['platform:staff.view', 'platform:tax.manage'],
      ),
    ).toEqual(['platform:tax.manage']);
  });
});

describe('a change to a staff member', () => {
  const base = {
    actorId: 'a',
    target: { id: 'b', status: 'active' as const },
    targetIsAdmin: false,
    activeAdmins: 2,
  };

  it('is never made on oneself, nor on someone removed', () => {
    expect(
      judgeStaffChange({
        ...base,
        target: { id: 'a', status: 'active' },
        change: 'role',
      }),
    ).toEqual({ allowed: false, reason: 'self' });
    expect(
      judgeStaffChange({
        ...base,
        target: { id: 'b', status: 'removed' },
        change: 'reinstate',
      }),
    ).toEqual({ allowed: false, reason: 'removed' });
  });

  it('never leaves the platform without an active administrator', () => {
    const last = { ...base, targetIsAdmin: true, activeAdmins: 1 };
    for (const change of ['suspend', 'remove'] as const) {
      expect(judgeStaffChange({ ...last, change })).toEqual({
        allowed: false,
        reason: 'last_admin',
      });
    }
    expect(
      judgeStaffChange({ ...last, change: 'role', newRoleIsAdmin: false }),
    ).toEqual({ allowed: false, reason: 'last_admin' });
    expect(
      judgeStaffChange({ ...last, activeAdmins: 2, change: 'suspend' }),
    ).toEqual({ allowed: true });
    // A suspended administrator is not the one keeping the platform run.
    expect(
      judgeStaffChange({
        ...last,
        target: { id: 'b', status: 'suspended' },
        change: 'remove',
      }),
    ).toEqual({ allowed: true });
  });

  it('refuses what would change nothing', () => {
    expect(
      judgeStaffChange({
        ...base,
        target: { id: 'b', status: 'suspended' },
        change: 'suspend',
      }),
    ).toEqual({ allowed: false, reason: 'no_change' });
    expect(judgeStaffChange({ ...base, change: 'reinstate' })).toEqual({
      allowed: false,
      reason: 'no_change',
    });
  });
});

describe('an invitation and a session', () => {
  const now = new Date('2026-12-24T10:00:00.000Z');

  it('works for 72 hours, once, until revoked', () => {
    const invite = {
      expiresAt: inviteExpiry(now),
      acceptedAt: null,
      revokedAt: null,
    };
    expect(invite.expiresAt).toBe('2026-12-27T10:00:00.000Z');
    expect(isInviteOpen(invite, now)).toBe(true);
    expect(isInviteOpen(invite, new Date('2026-12-27T10:00:00.000Z'))).toBe(
      false,
    );
    expect(
      isInviteOpen({ ...invite, acceptedAt: now.toISOString() }, now),
    ).toBe(false);
    expect(isInviteOpen({ ...invite, revokedAt: now.toISOString() }, now)).toBe(
      false,
    );
  });

  it('ends twelve hours after it began, whatever its tokens say', () => {
    const startedAt = '2026-12-24T00:00:00.000Z';
    expect(staffTokenExpiries(now, startedAt)).toEqual({
      accessExpiresAt: '2026-12-24T10:10:00.000Z',
      refreshExpiresAt: '2026-12-24T12:00:00.000Z',
    });
    const late = new Date('2026-12-24T11:55:00.000Z');
    expect(staffTokenExpiries(late, startedAt).accessExpiresAt).toBe(
      '2026-12-24T12:00:00.000Z',
    );
    expect(STAFF_SESSION_RULES.maxAgeSeconds).toBe(12 * 60 * 60);
  });
});
