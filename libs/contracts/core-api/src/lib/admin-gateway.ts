import { z } from 'zod';

/**
 * What the admin gateway asks core, for each request of HK's staff it lets
 * through (ADR 0121). It is a gateway of its own, apart from the merchant
 * gateway: it holds no staff session itself, asks core with a service token
 * that carries one of the scopes below, and from the answer mints the
 * 60-second staff token core's staff routes trust.
 */

/** The name the admin gateway signs its tokens as. */
export const ADMIN_GATEWAY_SERVICE = 'admin-gateway';

/** What the admin gateway may ask core for. Core lists these for it and for no other service. */
export const ADMIN_GATEWAY_SCOPES = {
  authenticateStaff: 'staff.sessions:authenticate',
} as const;

/**
 * Carried by the token the admin gateway forwards a `staff-public` request
 * with: no staff session, such as signing in or joining (ADR 0121). A route
 * of core for such requests requires it. Core lists it for the admin
 * gateway and for no other service.
 */
export const ADMIN_GATEWAY_FORWARD_SCOPE = 'core.staff-public:forward';

/** Where to ask, on core. Never routed from outside. */
export const CORE_ADMIN_GATEWAY_ROUTES = {
  authenticateStaff: '/internal/staff-sessions/authenticate',
} as const;

/**
 * Whose staff session is this? A token that is not a live session of an
 * active member of staff is answered 401, code STAFF_TOKEN_INVALID, whatever
 * the reason.
 */
export const authenticateStaffRequest = z.strictObject({
  /** As the client sent it. Opaque: core looks it up. */
  accessToken: z.string().min(1).max(512),
});
export type AuthenticateStaffRequest = z.infer<typeof authenticateStaffRequest>;

/**
 * The answers of core to "whose staff session is this?" that the admin
 * gateway passes on to the client as core gave them. Any other answer is a
 * 503 that says nothing of why.
 */
export const STAFF_SESSION_REFUSALS = {
  STAFF_TOKEN_INVALID: 401,
} as const;

/** What the admin gateway puts in the staff token it mints for the request. */
export const authenticatedStaff = z.object({
  staffId: z.uuid(),
  sessionId: z.uuid(),
  /** What the staff member may do, as of now: "platform:prices:publish". */
  permissions: z.array(z.string()),
});
export type AuthenticatedStaff = z.infer<typeof authenticatedStaff>;

/** Every route of HK's staff is under this, on core. */
export const STAFF_PREFIX = '/staff';

/**
 * What a route of the admin gateway needs of whoever calls it (ADR 0121):
 *
 * - staff-public: no staff session: signing in, its second step,
 *                 refreshing, joining. Forwarded with the admin gateway's
 *                 own service token (ADMIN_GATEWAY_FORWARD_SCOPE), and the
 *                 address counted against a stricter limit.
 * - staff:        a staff session. The admin gateway asks core whose it is,
 *                 and forwards a staff token.
 */
export const adminRouteKind = z.enum(['staff-public', 'staff']);
export type AdminRouteKind = z.infer<typeof adminRouteKind>;

/** A prefix of the admin gateway's routes, all to core, and what its routes need. */
export interface AdminRoute {
  prefix: string;
  kind: AdminRouteKind;
}

/**
 * The admin gateway's routes. The longest prefix wins, by whole segments:
 * everything under /staff needs a staff session, except these.
 */
export const ADMIN_ROUTES: readonly AdminRoute[] = [
  // Signing in, its second step, refreshing a session.
  { prefix: `${STAFF_PREFIX}/auth`, kind: 'staff-public' },
  // Opening an invitation, and joining with it.
  { prefix: `${STAFF_PREFIX}/join`, kind: 'staff-public' },
  { prefix: STAFF_PREFIX, kind: 'staff' },
];
