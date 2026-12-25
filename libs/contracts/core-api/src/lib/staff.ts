import { z } from 'zod';

/**
 * The routes of HK's staff accounts (ADR 0120, ADR 0122), reached only
 * through the admin gateway, which drops `/v1` (ADR 0121).
 *
 * - `/staff/auth/...` and `/staff/join/...` are `staff-public`: nobody is
 *   signed in yet. Core gets the admin gateway's own service token.
 * - Every other `/staff/...` route is `staff`: core gets a staff token, and
 *   each route needs a permission of its own, which the use case checks
 *   again. Seeing staff, invitations and roles needs `platform:staff.view`;
 *   changing any of them `platform:staff.manage`.
 *
 * Nobody gives more than they hold (ADR 0120): a role, an invitation or a
 * change that would give a permission its maker lacks is refused.
 */
export const CORE_STAFF_ROUTES = {
  /** POST: the email and password. Answers with the second step to take. */
  signIn: '/staff/auth/sign-in',
  /** POST: a code from the authenticator, or a backup code. Answers with tokens. */
  finishSignIn: '/staff/auth/sign-in/second-step',
  /** POST: a refresh token, which works once, for new tokens. */
  refresh: '/staff/auth/refresh',
  /**
   * POST: ends the session of the access token in the body. Under
   * `/staff/auth`, as the session is ended by the token itself.
   */
  signOut: '/staff/auth/sign-out',
  /** POST: what an invitation is for, with a new authenticator secret to add. */
  openInvite: '/staff/join/open',
  /** POST: makes the account, with the password and a code. */
  acceptInvite: '/staff/join/accept',
  /** GET: every staff member. */
  members: '/staff/members',
  /** POST: another role, suspend, reinstate or remove. */
  memberChanges: '/staff/members/:staffId/changes',
  /** GET: the open invitations. POST: invites a work email with a role. */
  invites: '/staff/invites',
  /** DELETE: revokes an open invitation. */
  invite: '/staff/invites/:inviteId',
  /** GET: every role. POST: makes one. */
  roles: '/staff/roles',
  /** PATCH: changes one. DELETE: one nobody holds or is invited with. */
  role: '/staff/roles/:roleId',
} as const;

/**
 * The refusals of the staff routes that tell a client to wait, with 429 and
 * a Retry-After header: too many wrong passwords or codes (ADR 0120).
 */
export const STAFF_WAIT_REFUSALS = ['STAFF_LOCKED'] as const;

/**
 * The limits below only stop a request that is plainly not what a client
 * sends. Core checks each value itself, and its refusal says what is
 * wrong.
 */
const email = z.string().min(1).max(320);
const password = z.string().min(1).max(1024);
const token = z.string().min(1).max(512);
/** Six digits from the app, or a backup code ("ABCDE-FGHJK"). */
const code = z.string().min(1).max(40);
const name = z.string().min(1).max(200);
const permissions = z.array(z.string().min(1).max(100)).max(500);

export const staffSignInRequest = z.strictObject({ email, password });
export type StaffSignInRequest = z.infer<typeof staffSignInRequest>;

/** The second step to take, for five minutes. */
export const staffSignInStarted = z.object({
  signInToken: z.string(),
  /** ISO 8601. */
  expiresAt: z.string(),
});
export type StaffSignInStarted = z.infer<typeof staffSignInStarted>;

export const staffFinishSignInRequest = z.strictObject({
  signInToken: token,
  code,
});
export type StaffFinishSignInRequest = z.infer<typeof staffFinishSignInRequest>;

export const staffRefreshRequest = z.strictObject({ refreshToken: token });
export type StaffRefreshRequest = z.infer<typeof staffRefreshRequest>;

export const staffSignOutRequest = z.strictObject({ accessToken: token });
export type StaffSignOutRequest = z.infer<typeof staffSignOutRequest>;

/** A staff session's tokens. The session ends twelve hours after sign-in. */
export const staffSessionTokens = z.object({
  sessionId: z.uuid(),
  accessToken: z.string(),
  /** ISO 8601. */
  accessExpiresAt: z.string(),
  refreshToken: z.string(),
  /** ISO 8601: the session's end. No refresh goes past it. */
  refreshExpiresAt: z.string(),
});
export type StaffSessionTokens = z.infer<typeof staffSessionTokens>;

export const staffInviteTokenRequest = z.strictObject({ token });
export type StaffInviteTokenRequest = z.infer<typeof staffInviteTokenRequest>;

/**
 * What an invitation is for, and the authenticator secret to add in the
 * app (as a QR code of `uri`). Opened again, the secret is replaced.
 */
export const staffInviteOpened = z.object({
  email: z.string(),
  name: z.string(),
  roleName: z.string(),
  secret: z.string(),
  uri: z.string(),
  /** ISO 8601. */
  expiresAt: z.string(),
});
export type StaffInviteOpened = z.infer<typeof staffInviteOpened>;

export const staffAcceptInviteRequest = z.strictObject({
  token,
  password,
  /** A code from the authenticator just added. */
  code,
});
export type StaffAcceptInviteRequest = z.infer<typeof staffAcceptInviteRequest>;

/** The account made. The backup codes are shown this once. */
export const staffJoined = z.object({
  staffId: z.uuid(),
  backupCodes: z.array(z.string()),
});
export type StaffJoined = z.infer<typeof staffJoined>;

export const staffStatus = z.enum(['active', 'suspended', 'removed']);

export const staffMemberView = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  roleId: z.uuid(),
  status: staffStatus,
  /** ISO 8601. */
  createdAt: z.string(),
});
export type StaffMemberView = z.infer<typeof staffMemberView>;

export const staffMembers = z.object({ staff: z.array(staffMemberView) });
export type StaffMembers = z.infer<typeof staffMembers>;

/**
 * - `role`: gives another role, named by `roleId`.
 * - `suspend`: stops sign-in; `reinstate` lets them in again.
 * - `remove`: for good. The record stays for the trail.
 *
 * Every change but `reinstate` ends their sessions at once.
 */
export const staffChangeRequest = z.discriminatedUnion('change', [
  z.strictObject({ change: z.literal('role'), roleId: z.uuid() }),
  z.strictObject({ change: z.literal('suspend') }),
  z.strictObject({ change: z.literal('reinstate') }),
  z.strictObject({ change: z.literal('remove') }),
]);
export type StaffChangeRequest = z.infer<typeof staffChangeRequest>;

export const staffInviteRequest = z.strictObject({
  email,
  name,
  roleId: z.uuid(),
  /** The email's language: "en" or "fr". English when left out. */
  locale: z.enum(['en', 'fr']).optional(),
});
export type StaffInviteRequest = z.infer<typeof staffInviteRequest>;

/**
 * The link goes by email to the person invited, and only there: no answer
 * holds it. `delivery` is `sent` when a provider took the email, `unknown`
 * when it timed out and may have gone: if it does not arrive, revoke the
 * invitation and invite again.
 */
export const staffInviteSent = z.object({
  inviteId: z.uuid(),
  /** ISO 8601. */
  expiresAt: z.string(),
  delivery: z.enum(['sent', 'unknown']),
});
export type StaffInviteSent = z.infer<typeof staffInviteSent>;

export const staffInviteView = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  roleId: z.uuid(),
  /** ISO 8601. */
  expiresAt: z.string(),
  /** ISO 8601. */
  createdAt: z.string(),
});
export type StaffInviteView = z.infer<typeof staffInviteView>;

export const staffInvites = z.object({ invites: z.array(staffInviteView) });
export type StaffInvites = z.infer<typeof staffInvites>;

export const staffCreateRoleRequest = z.strictObject({ name, permissions });
export type StaffCreateRoleRequest = z.infer<typeof staffCreateRoleRequest>;

/** What is left out stays as it is. `permissions` replaces the whole list. */
export const staffUpdateRoleRequest = z
  .strictObject({
    name: name.optional(),
    permissions: permissions.optional(),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    'changes nothing',
  );
export type StaffUpdateRoleRequest = z.infer<typeof staffUpdateRoleRequest>;

export const staffRoleView = z.object({
  id: z.uuid(),
  /** `hk_admin` for "HK administrator", which is never changed; null otherwise. */
  key: z.string().nullable(),
  name: z.string(),
  /** What it gives: every platform permission for the administrator's. */
  permissions: z.array(z.string()),
  /** ISO 8601. */
  createdAt: z.string(),
});
export type StaffRoleView = z.infer<typeof staffRoleView>;

export const staffRoles = z.object({ roles: z.array(staffRoleView) });
export type StaffRoles = z.infer<typeof staffRoles>;
