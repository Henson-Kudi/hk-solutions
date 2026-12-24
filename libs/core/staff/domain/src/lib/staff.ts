import { parseEmailAddress } from '@hk/core/comms/domain';
import {
  PLATFORM_PERMISSIONS,
  isPlatformPermission,
  type PlatformPermission,
} from '@hk/contracts/permissions';
import type { AttemptRules } from '@hk/core/identity/domain';
import { err, ok, type Result } from '@hk/platform/universal';
import { STAFF_ERRORS, staffFailure } from './errors';

/**
 * HK's staff (ADR 0120): who runs the platform, apart from every business.
 *
 * A staff member signs in with a work email, a password and the
 * authenticator, and holds one role: a set of platform permissions.
 */

export const STAFF_STATUSES = ['active', 'suspended', 'removed'] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];

export interface StaffMember {
  id: string;
  /** Lower case. Unique among staff who are not removed. */
  email: string;
  name: string;
  roleId: string;
  status: StaffStatus;
  passwordHash: string;
  createdAt: string;
  /** Who invited them; null for the first administrator. */
  invitedBy: string | null;
}

/** The role every platform permission comes with. Seeded, never changed. */
export const HK_ADMIN_ROLE_KEY = 'hk_admin';
export const HK_ADMIN_ROLE_NAME = 'HK administrator';

export interface StaffRole {
  id: string;
  /** `hk_admin` for the seeded role; null for the roles staff make. */
  key: string | null;
  name: string;
  permissions: PlatformPermission[];
  createdAt: string;
}

export const isAdminRole = (role: Pick<StaffRole, 'key'>): boolean =>
  role.key === HK_ADMIN_ROLE_KEY;

/** What a role gives: every platform permission for the administrator's. */
export const permissionsOfRole = (
  role: Pick<StaffRole, 'key' | 'permissions'>,
): PlatformPermission[] =>
  isAdminRole(role) ? [...PLATFORM_PERMISSIONS] : [...role.permissions];

export const STAFF_RULES = {
  nameMinLength: 2,
  nameMaxLength: 100,
  roleNameMinLength: 2,
  roleNameMaxLength: 40,
  /** How long an invitation works. */
  inviteTtlHours: 72,
  /** How long between the password and the authenticator code. */
  pendingSignInTtlSeconds: 5 * 60,
} as const;

/**
 * Wrong passwords, and wrong codes, before the account locks: five in an
 * hour lock it for an hour. Stricter than a person's ten, as staff reach
 * every business (ADR 0120).
 */
export const STAFF_LOCKOUT_RULES: AttemptRules = {
  maxAttempts: 5,
  lockSeconds: 60 * 60,
  windowSeconds: 60 * 60,
};

/**
 * A staff session ends twelve hours after it began, whatever happens.
 * Inside that, a short access token is refreshed by a refresh token that
 * works once (ADR 0017).
 */
export const STAFF_SESSION_RULES = {
  accessTtlSeconds: 10 * 60,
  maxAgeSeconds: 12 * 60 * 60,
  /** A refresh sent again within this, its reply lost, is answered again. */
  retryGraceSeconds: 30,
} as const;

/** When a session's tokens stop working: never past the session's end. */
export const staffTokenExpiries = (
  now: Date,
  startedAt: string,
): { accessExpiresAt: string; refreshExpiresAt: string } => {
  const end = Date.parse(startedAt) + STAFF_SESSION_RULES.maxAgeSeconds * 1000;
  const access = Math.min(
    now.getTime() + STAFF_SESSION_RULES.accessTtlSeconds * 1000,
    end,
  );
  return {
    accessExpiresAt: new Date(access).toISOString(),
    refreshExpiresAt: new Date(end).toISOString(),
  };
};

const clean = (input: unknown): string =>
  typeof input === 'string'
    ? input
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

const lengthOf = (text: string): number => Array.from(text).length;

/** A work email, in lower case. */
export const parseStaffEmail = (input: unknown): Result<string> => {
  const email = parseEmailAddress(input);
  return email.ok
    ? ok(email.value.toLowerCase())
    : err(staffFailure(STAFF_ERRORS.EMAIL_INVALID, 'The email is not valid.'));
};

export const parseStaffName = (input: unknown): Result<string> => {
  const name = clean(input);
  const length = lengthOf(name);
  return length >= STAFF_RULES.nameMinLength &&
    length <= STAFF_RULES.nameMaxLength
    ? ok(name)
    : err(
        staffFailure(
          STAFF_ERRORS.NAME_INVALID,
          'A name is 2 to 100 characters long.',
        ),
      );
};

export const parseStaffRoleName = (input: unknown): Result<string> => {
  const name = clean(input);
  const length = lengthOf(name);
  return length >= STAFF_RULES.roleNameMinLength &&
    length <= STAFF_RULES.roleNameMaxLength
    ? ok(name)
    : err(
        staffFailure(
          STAFF_ERRORS.ROLE_NAME_INVALID,
          'A role name is 2 to 40 characters long.',
        ),
      );
};

/** How role names are compared, so "Support" and " support " are one. */
export const staffRoleNameKey = (name: string): string =>
  name.trim().toLowerCase();

/**
 * A role's permissions: platform permissions only, at least one, with no
 * repeats, in the registry's order so a set is always stored the same way.
 */
export const parseStaffRolePermissions = (
  input: unknown,
): Result<PlatformPermission[]> => {
  if (!Array.isArray(input) || input.length === 0) {
    return err(
      staffFailure(
        STAFF_ERRORS.ROLE_PERMISSION_UNKNOWN,
        'A role needs a list of at least one permission.',
      ),
    );
  }
  const unknown = input.filter((item) => !isPlatformPermission(item));
  if (unknown.length > 0) {
    return err(
      staffFailure(
        STAFF_ERRORS.ROLE_PERMISSION_UNKNOWN,
        'The list has a permission that is not a platform permission.',
        'validation',
        { unknown: unknown.length },
      ),
    );
  }
  const wanted = new Set<unknown>(input);
  return ok(
    PLATFORM_PERMISSIONS.filter((permission) => wanted.has(permission)),
  );
};

/** The permissions in `wanted` that `held` does not have. */
export const permissionsBeyond = (
  held: readonly string[],
  wanted: readonly string[],
): string[] => {
  const own = new Set(held);
  return wanted.filter((permission) => !own.has(permission));
};

export const STAFF_CHANGES = [
  'role',
  'suspend',
  'reinstate',
  'remove',
] as const;
export type StaffChange = (typeof STAFF_CHANGES)[number];

export type StaffChangeVerdict =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'self' | 'removed' | 'last_admin' | 'no_change';
    };

/**
 * Whether a change to a staff member may be made at all, before any
 * question of permissions (ADR 0120):
 *
 * - nobody changes, suspends or removes themselves;
 * - a removed staff member is not changed again;
 * - the last active administrator keeps the role, and is never suspended
 *   or removed, so the platform is never left without one;
 * - suspending the suspended, or letting in the active, changes nothing.
 */
export const judgeStaffChange = (input: {
  actorId: string;
  target: Pick<StaffMember, 'id' | 'status'>;
  targetIsAdmin: boolean;
  /** The role it would get, for a change of role. */
  newRoleIsAdmin?: boolean;
  /** Active staff holding the administrator's role, the target included. */
  activeAdmins: number;
  change: StaffChange;
}): StaffChangeVerdict => {
  const { target, change } = input;
  if (target.id === input.actorId) return { allowed: false, reason: 'self' };
  if (target.status === 'removed') {
    return { allowed: false, reason: 'removed' };
  }
  if (
    (change === 'suspend' && target.status === 'suspended') ||
    (change === 'reinstate' && target.status === 'active')
  ) {
    return { allowed: false, reason: 'no_change' };
  }
  const losesAdmin =
    change === 'suspend' ||
    change === 'remove' ||
    (change === 'role' && input.newRoleIsAdmin !== true);
  if (
    losesAdmin &&
    input.targetIsAdmin &&
    target.status === 'active' &&
    input.activeAdmins <= 1
  ) {
    return { allowed: false, reason: 'last_admin' };
  }
  return { allowed: true };
};

export interface StaffInvite {
  id: string;
  email: string;
  name: string;
  roleId: string;
  /** The hash of the token in the link; the token itself is never kept. */
  tokenHash: string;
  /** Null for the first administrator's, made on the server. */
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export const inviteExpiry = (now: Date): string =>
  new Date(
    now.getTime() + STAFF_RULES.inviteTtlHours * 60 * 60 * 1000,
  ).toISOString();

/** An invitation can be taken while it is neither used, revoked nor past its time. */
export const isInviteOpen = (
  invite: Pick<StaffInvite, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
  now: Date,
): boolean =>
  invite.acceptedAt === null &&
  invite.revokedAt === null &&
  invite.expiresAt > now.toISOString();
