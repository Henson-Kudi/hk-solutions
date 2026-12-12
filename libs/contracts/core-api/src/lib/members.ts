import { z } from 'zod';

/**
 * The members of a business (ADR 0020, ADR 0097), under /members, a prefix
 * of the `business` kind. People join through an invite; here they are
 * seen, changed, suspended and removed.
 *
 * Seeing them needs `members:view`, removing one `members:remove`, and the
 * rest `members:update`. Nobody gives, or acts on, access greater than
 * their own: neither more permissions nor more branches. Nobody changes
 * their own membership, and the owner's never changes.
 *
 * Changing a member's role and removing one need a step-up as well.
 */
export const MEMBERS_PREFIX = '/members';

export const CORE_MEMBER_ROUTES = {
  /** GET: every member, suspended ones too, the longest-standing first. */
  members: '/members',
  /** DELETE: removes one, after a step-up. */
  member: '/members/:memberId',
  /** PUT: gives another role, after a step-up. */
  role: '/members/:memberId/role',
  /** PUT: the branches the person may work in. */
  branches: '/members/:memberId/branches',
  /** POST: keeps the person out at once, until reinstated. */
  suspend: '/members/:memberId/suspend',
  /** POST: lets a suspended person in again. */
  reinstate: '/members/:memberId/reinstate',
} as const;

const branchIds = z.array(z.uuid()).nullable();

export const changeMemberRoleRequest = z.strictObject({ roleId: z.uuid() });
export type ChangeMemberRoleRequest = z.infer<typeof changeMemberRoleRequest>;

/**
 * Null means every branch, and must be said: leaving it out is refused, so
 * that a client's mistake does not open every branch to someone.
 */
export const setMemberBranchesRequest = z.strictObject({
  branchIds: z.array(z.uuid()).min(1).max(500).nullable(),
});
export type SetMemberBranchesRequest = z.infer<typeof setMemberBranchesRequest>;

/** A removed member is not listed. */
const status = z.enum(['active', 'suspended']);

export const memberSummary = z.object({
  /** The membership's id: what the routes take as `memberId`. */
  id: z.uuid(),
  userId: z.uuid(),
  /** Null when the account no longer exists. */
  name: z.string().nullable(),
  /** The name is in English for a built-in role: a client translates by `key`. */
  role: z
    .object({ id: z.uuid(), key: z.string().nullable(), name: z.string() })
    .nullable(),
  /** Null for every branch. */
  branchIds,
  status,
  /** ISO 8601. */
  joinedAt: z.string(),
});
export type MemberSummary = z.infer<typeof memberSummary>;

export const businessMembers = z.object({ members: z.array(memberSummary) });
export type BusinessMembers = z.infer<typeof businessMembers>;

/** A member as a change left them. */
export const memberState = z.object({
  id: z.uuid(),
  roleId: z.uuid(),
  branchIds,
  status,
});
export type MemberState = z.infer<typeof memberState>;
