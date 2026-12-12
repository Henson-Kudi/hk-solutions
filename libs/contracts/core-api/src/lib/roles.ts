import { z } from 'zod';

/**
 * The roles of a business (ADR 0020, ADR 0096), under /roles, a prefix of
 * the `business` kind. A role is a named set of permissions; every member
 * has one.
 *
 * Seeing them needs `roles:view`, the rest `roles:manage`. Nobody creates,
 * changes or deletes a role that allows more than they may do themselves.
 * Changing one needs a step-up as well (`core.roles.update`), because it
 * changes at once what everyone who holds it may do.
 */
export const ROLES_PREFIX = '/roles';

export const CORE_ROLE_ROUTES = {
  /** GET: every role of the business. POST: makes one. */
  roles: '/roles',
  /** PATCH: changes one, after a step-up. DELETE: one nobody holds. */
  role: '/roles/:roleId',
} as const;

/**
 * 2 to 40 characters: core says so with a code of its own. Permissions are
 * of @hk/contracts/permissions, and core refuses any other.
 */
const name = z.string().min(1).max(200);
const permissions = z.array(z.string().min(1).max(100)).max(500);

export const createRoleRequest = z.strictObject({
  name,
  permissions,
  /** Whoever holds it must have a passkey or the authenticator app (ADR 0094). */
  requiresStrongFactor: z.boolean().optional(),
});
export type CreateRoleRequest = z.infer<typeof createRoleRequest>;

/** What is left out stays as it is. `permissions` replaces the whole list. */
export const updateRoleRequest = z
  .strictObject({
    name: name.optional(),
    permissions: permissions.optional(),
    requiresStrongFactor: z.boolean().optional(),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    'changes nothing',
  );
export type UpdateRoleRequest = z.infer<typeof updateRoleRequest>;

export const roleView = z.object({
  id: z.uuid(),
  /**
   * "owner", "manager", "cashier"… for a built-in role, which keeps its
   * name and cannot be deleted; null for one the business made. The owner's
   * cannot be changed at all.
   */
  key: z.string().nullable(),
  /** In English for a built-in role: a client translates by `key`. */
  name: z.string(),
  /** What it allows. For the owner, everything there is. */
  permissions: z.array(z.string()),
  /** Always true for the owner. */
  requiresStrongFactor: z.boolean(),
});
export type RoleView = z.infer<typeof roleView>;

export const businessRoles = z.object({ roles: z.array(roleView) });
export type BusinessRoles = z.infer<typeof businessRoles>;
