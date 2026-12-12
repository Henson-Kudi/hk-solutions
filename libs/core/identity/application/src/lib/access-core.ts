import type { Permission } from '@hk/contracts/permissions';
import {
  IDENTITY_ERRORS,
  branchesWithin,
  grantedBy,
  isOwnerRole,
  roleRequiresStrongFactor,
  permissionsBeyond,
  permissionsHeld,
  type Membership,
  type Role,
} from '@hk/core/identity/domain';
import type { Clock, DomainError } from '@hk/platform/universal';
import { identityFailure } from './otp-flow';
import type {
  AccessAudit,
  AccessAuditEvent,
  BusinessScope,
  MembershipDirectory,
  MembershipRepository,
  ProductEntitlements,
  RoleRepository,
} from './ports';

/**
 * The checks and steps shared by everything that changes who may enter a
 * business: the access use cases and the invite use cases. Keeping them in
 * one place means a person admitted through an invite passes exactly the
 * checks of a person added directly.
 *
 * Everything here runs inside AccessUnitOfWork.tenant.
 */

/** Who is acting, and in which business. Every managing use case takes this. */
export interface Acting {
  scope: BusinessScope;
  actorUserId: string;
}

export const denied = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    undefined,
    'forbidden',
  );

export const notFound = (code: string, what: string): DomainError =>
  identityFailure(code, `The ${what} was not found.`, undefined, 'not-found');

export const conflict = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): DomainError => identityFailure(code, message, details, 'conflict');

export const forbidden = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): DomainError => identityFailure(code, message, details, 'forbidden');

export interface AccessCoreOptions {
  roles: RoleRepository;
  memberships: MembershipRepository;
  directory: MembershipDirectory;
  entitlements: ProductEntitlements;
  audit?: AccessAudit;
  clock: Clock;
  newId: () => string;
}

/** The acting member, checked. */
export interface CheckedActor {
  membership: Membership;
  role: Role;
  /** Everything the actor's role grants. */
  granted: string[];
}

export interface AccessCore {
  nowIso(): string;
  /** Writes to the business's audit trail, when there is one. */
  record(scope: BusinessScope, event: AccessAuditEvent): Promise<void>;
  /**
   * The acting member, checked: an active member of this business whose
   * role holds `needed`. Refuses with IDENTITY_ACCESS_DENIED otherwise.
   */
  actorIn(acting: Acting, needed: Permission): Promise<CheckedActor>;
  /** Refuses when `wanted` has a permission that `granted` does not. */
  mustNotExceed(granted: readonly string[], wanted: readonly string[]): void;
  /** Refuses when `wanted` has a branch the actor may not work in. */
  mustBeWithinBranches(
    actor: CheckedActor,
    wanted: readonly string[] | null,
  ): void;
  /** Mirrors a membership in the directory. */
  setDirectory(scope: BusinessScope, membership: Membership): Promise<void>;
  /** A role that may be handed to a member by someone holding `granted`. */
  assignableRole(roleId: string, granted: readonly string[]): Promise<Role>;
  /**
   * Makes a person a member with a role already checked by assignableRole.
   * A person removed earlier gets the same membership back; anyone who is
   * a member already, suspended included, is refused.
   */
  admit(
    scope: BusinessScope,
    input: {
      userId: string;
      role: Role;
      branchIds: readonly string[] | null;
      /** Who the audit trail names as having done it. */
      recordedAs: string;
      /** The invite this came from, when there was one. */
      inviteId?: string;
    },
  ): Promise<Membership>;
}

export const createAccessCore = (options: AccessCoreOptions): AccessCore => {
  const { roles, memberships, directory, entitlements, audit, clock, newId } =
    options;

  const nowIso = (): string => clock.now().toISOString();

  const record: AccessCore['record'] = async (scope, event) => {
    if (audit) await audit.record(scope, event);
  };

  const actorIn: AccessCore['actorIn'] = async (acting, needed) => {
    const membership = await memberships.findByUser(acting.actorUserId);
    const role =
      membership && membership.status === 'active'
        ? await roles.findById(membership.roleId)
        : null;
    if (!membership || !role) throw denied();
    const held = permissionsHeld(
      role,
      await entitlements.enabledProducts(acting.scope),
    );
    if (!held.includes(needed)) throw denied();
    return { membership, role, granted: grantedBy(role) };
  };

  const mustNotExceed: AccessCore['mustNotExceed'] = (granted, wanted) => {
    const beyond = permissionsBeyond(granted, wanted);
    if (beyond.length > 0) {
      throw forbidden(
        IDENTITY_ERRORS.PERMISSION_EXCEEDS_OWN,
        'You cannot give, or act on, access greater than your own.',
        { permissions: beyond.length },
      );
    }
  };

  const mustBeWithinBranches: AccessCore['mustBeWithinBranches'] = (
    actor,
    wanted,
  ) => {
    if (!branchesWithin(actor.membership.branchIds, wanted)) {
      throw forbidden(
        IDENTITY_ERRORS.BRANCHES_EXCEED_OWN,
        'You cannot give, or act on, access to branches you may not work in.',
      );
    }
  };

  const setDirectory: AccessCore['setDirectory'] = async (
    scope,
    membership,
  ) => {
    // A role that has gone requires nothing: its holder is refused anyway.
    const role = await roles.findById(membership.roleId);
    await directory.set({
      userId: membership.userId,
      tenantId: scope.tenantId,
      businessId: scope.businessId,
      active: membership.status === 'active',
      strongFactorRequired: role !== null && roleRequiresStrongFactor(role),
    });
  };

  const assignableRole: AccessCore['assignableRole'] = async (
    roleId,
    granted,
  ) => {
    const role = await roles.findById(roleId);
    if (!role) throw notFound(IDENTITY_ERRORS.ROLE_NOT_FOUND, 'role');
    if (isOwnerRole(role)) {
      throw forbidden(
        IDENTITY_ERRORS.OWNER_PROTECTED,
        'Nobody can be made owner by giving them the owner role.',
      );
    }
    mustNotExceed(granted, role.permissions);
    return role;
  };

  const admit: AccessCore['admit'] = async (scope, input) => {
    const existing = await memberships.findByUser(input.userId);
    if (existing && existing.status !== 'removed') {
      throw conflict(
        IDENTITY_ERRORS.MEMBER_EXISTS,
        'This person is already a member of the business.',
      );
    }
    const membership = existing
      ? await memberships.update({
          ...existing,
          roleId: input.role.id,
          branchIds: input.branchIds,
          status: 'active',
          joinedAt: nowIso(),
        })
      : {
          id: newId(),
          userId: input.userId,
          roleId: input.role.id,
          branchIds: input.branchIds,
          status: 'active' as const,
          joinedAt: nowIso(),
          version: 1,
        };
    if (!existing) await memberships.create(membership);
    await setDirectory(scope, membership);
    await record(scope, {
      actorUserId: input.recordedAs,
      action: 'create',
      entityType: 'core.membership',
      entityId: membership.id,
      details: {
        userId: membership.userId,
        roleId: input.role.id,
        ...(input.inviteId === undefined ? {} : { inviteId: input.inviteId }),
      },
    });
    return membership;
  };

  return {
    nowIso,
    record,
    actorIn,
    mustNotExceed,
    mustBeWithinBranches,
    setDirectory,
    assignableRole,
    admit,
  };
};
