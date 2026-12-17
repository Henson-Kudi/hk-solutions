import { PRODUCT_KEYS } from '@hk/contracts/product-manifest';
import { z } from 'zod';
import { ACCOUNTS_PREFIX } from './accounts';
import { AUTH_PREFIX } from './identity';
import { BILLING_PREFIX, ENTITLEMENTS_PREFIX } from './billing';
import { BUSINESS_PREFIX, COUNTRIES_PREFIX } from './business';
import { INVITES_PREFIX } from './invites';
import { AUDIT_EVENTS_PREFIX } from './audit';
import { CATALOG_PREFIX } from './catalog';
import { CONTACTS_PREFIX } from './contacts';
import { DOCUMENTS_PREFIX } from './documents';
import { FILES_PREFIX } from './files';
import { LEDGER_PREFIX } from './ledger';
import { BRANCHES_PREFIX, WAREHOUSES_PREFIX } from './locations';
import { ME_PREFIX } from './me';
import { MEMBERS_PREFIX } from './members';
import { ONBOARDING_PREFIX } from './onboarding';
import { ROLES_PREFIX } from './roles';

/**
 * What the gateway asks core, for each request it lets through (plan
 * section 13.1, ADR 0067).
 *
 * The gateway holds no session and no membership itself. It asks core, with
 * a service token that carries one of the scopes below, and from the answer
 * mints the 60-second token the services behind it trust (ADR 0007).
 */

/** The name core is addressed by: the audience of a token meant for it. */
export const CORE_SERVICE = 'core';

/** The name the gateway signs its tokens as. */
export const GATEWAY_SERVICE = 'gateway';

/** What the gateway may ask core for. Core lists these for the gateway and for no other service. */
export const GATEWAY_SCOPES = {
  authenticateSession: 'identity.sessions:authenticate',
  admit: 'core.admissions:check',
} as const;

/**
 * Carried by the token the gateway forwards a `public` request with: no
 * session, such as signing up (ADR 0079). Not a question the gateway asks
 * core: a route of core for such requests requires it. Core lists it for
 * the gateway and for no other service.
 */
export const GATEWAY_FORWARD_SCOPE = 'core.public:forward';

/** Where to ask, on core. Never routed from outside. */
export const CORE_GATEWAY_ROUTES = {
  authenticateSession: '/internal/sessions/authenticate',
  admit: '/internal/admissions',
} as const;

const uuid = z.uuid();

/** An access token as the client sent it. Opaque: core looks it up. */
const accessToken = z.string().min(1).max(512);

/**
 * Whose session is this? For a request that names no business: the list of
 * a person's businesses, their own account.
 *
 * A token that is not a live session is answered 401, code
 * IDENTITY_SESSION_INVALID, whatever the reason.
 */
export const authenticateSessionRequest = z.strictObject({ accessToken });
export type AuthenticateSessionRequest = z.infer<
  typeof authenticateSessionRequest
>;

/**
 * The answers of core to "whose session is this?" that the gateway passes on
 * to the client as core gave them. Any other answer is a 503 that says
 * nothing of why (ADR 0079).
 */
export const SESSION_REFUSALS = {
  IDENTITY_SESSION_INVALID: 401,
} as const;

export const authenticatedSession = z.object({
  userId: uuid,
  sessionId: uuid,
  /** How the person proved who they are: "password", "otp" or "passkey". */
  method: z.enum(['password', 'otp', 'passkey']),
  /** ISO 8601. When the person signed in. */
  signedInAt: z.string(),
  /** ISO 8601. The gateway may keep the answer no longer than this. */
  accessExpiresAt: z.string(),
  /**
   * The person must set up a passkey or the authenticator app first: the
   * session may do nothing else, but sign out (ADR 0094).
   */
  setupOnly: z.boolean(),
});
export type AuthenticatedSession = z.infer<typeof authenticatedSession>;

/** A product a route belongs to, or "core" for core's own routes. */
export const routeProduct = z.enum(['core', ...PRODUCT_KEYS]);
export type RouteProduct = z.infer<typeof routeProduct>;

/**
 * What a route needs of whoever calls it (ADR 0079):
 *
 * - public:   no session: signing up, signing in. The gateway forwards it
 *             with a service token of its own (GATEWAY_FORWARD_SCOPE),
 *             and counts the address against a stricter limit.
 * - account:  a session, and no business: "my sessions", "my businesses".
 *             The gateway asks core whose session it is, and forwards a
 *             person token.
 * - business: a session and a business, as every route of a product is. The
 *             gateway asks core for an admission, and forwards a user token.
 */
export const routeKind = z.enum(['public', 'account', 'business']);
export type RouteKind = z.infer<typeof routeKind>;

/** A prefix of core's own public routes, and what its routes need. */
export interface CorePublicRoute {
  /** As a manifest writes it: "/businesses". */
  prefix: string;
  kind: RouteKind;
}

/**
 * The prefixes of core's own public routes, which the gateway forwards to
 * core. A `business` one is for any business, whatever products it has.
 * A prefix is added here with core's first route under it.
 */
export const CORE_PUBLIC_ROUTES: readonly CorePublicRoute[] = [
  // Signing up and signing in (ADR 0080).
  { prefix: AUTH_PREFIX, kind: 'public' },
  // A person's own account: sessions, the password (ADR 0081).
  { prefix: ME_PREFIX, kind: 'account' },
  // What each country asks of a business (ADR 0099).
  { prefix: COUNTRIES_PREFIX, kind: 'account' },
  // The business itself (ADR 0099).
  { prefix: BUSINESS_PREFIX, kind: 'business' },
  // Its branches and warehouses (ADR 0100).
  { prefix: BRANCHES_PREFIX, kind: 'business' },
  { prefix: WAREHOUSES_PREFIX, kind: 'business' },
  // Its chart of accounts (ADR 0104).
  { prefix: ACCOUNTS_PREFIX, kind: 'business' },
  // Its books (ADR 0105).
  { prefix: LEDGER_PREFIX, kind: 'business' },
  // Its contacts (ADR 0107).
  { prefix: CONTACTS_PREFIX, kind: 'business' },
  { prefix: AUDIT_EVENTS_PREFIX, kind: 'business' },
  { prefix: CATALOG_PREFIX, kind: 'business' },
  // How its documents are numbered and look (ADR 0111).
  { prefix: DOCUMENTS_PREFIX, kind: 'business' },
  // Its files, uploaded here and read through what owns them (ADR 0112).
  { prefix: FILES_PREFIX, kind: 'business' },
  // What it has of HK's products, and what it pays (ADR 0101).
  { prefix: ENTITLEMENTS_PREFIX, kind: 'business' },
  { prefix: BILLING_PREFIX, kind: 'business' },
  // Inviting people into a business (ADR 0084).
  { prefix: INVITES_PREFIX, kind: 'business' },
  // The members of a business (ADR 0097).
  { prefix: MEMBERS_PREFIX, kind: 'business' },
  // Setting a business up (ADR 0098).
  { prefix: ONBOARDING_PREFIX, kind: 'business' },
  // The roles of a business, and what each allows (ADR 0096).
  { prefix: ROLES_PREFIX, kind: 'business' },
];

/**
 * May this request go through? One question for the five things the
 * gateway must know before it forwards a request made in a business:
 *
 * 1. the session is live                      else 401 IDENTITY_SESSION_INVALID
 *    and not held to setting up a passkey or
 *    the authenticator (ADR 0094)             else 403 IDENTITY_STRONG_FACTOR_REQUIRED
 * 2. the person is an active member, and may
 *    work in the branch the request names     else 403 IDENTITY_ACCESS_DENIED
 * 3. the business is open to them (while it is
 *    being set up, to its owner only)         else 403 TENANCY_BUSINESS_IN_SETUP
 * 4. the branch the request names, if any, is
 *    an open branch of the business           else 404 TENANCY_BRANCH_NOT_FOUND
 * 5. the business has the product, and may
 *    write to it if the request writes        else 402 PRODUCT_NOT_ENABLED
 *                                                  or PRODUCT_READ_ONLY
 *
 * They are asked in that order, and the first refusal is the answer.
 *
 * ADMISSION_REFUSALS lists them: the code of each, and its status. The
 * gateway passes these on to the client as core gave them, and no other
 * answer of core's. A refusal core adds is added here.
 */
export const ADMISSION_REFUSALS = {
  IDENTITY_SESSION_INVALID: 401,
  IDENTITY_STRONG_FACTOR_REQUIRED: 403,
  IDENTITY_ACCESS_DENIED: 403,
  TENANCY_BUSINESS_IN_SETUP: 403,
  TENANCY_BRANCH_NOT_FOUND: 404,
  PRODUCT_NOT_ENABLED: 402,
  PRODUCT_READ_ONLY: 402,
} as const;

export const admissionRequest = z.strictObject({
  accessToken,
  /** From the request's X-Business-Id header. */
  businessId: uuid,
  /** From the request's X-Branch-Id header, when it has one. */
  branchId: uuid.nullable().optional(),
  /** The product the route belongs to, from the route table. */
  product: routeProduct,
  /** "write" for POST, PUT, PATCH and DELETE; "read" otherwise. */
  mode: z.enum(['read', 'write']),
});
export type AdmissionRequest = z.infer<typeof admissionRequest>;

/** What the gateway puts in the token it mints for the request. */
export const admission = z.object({
  userId: uuid,
  sessionId: uuid,
  tenantId: uuid,
  businessId: uuid,
  /** The branch the request is for, or null when it names none. */
  branchId: uuid.nullable(),
  isOwner: z.boolean(),
  /** What the person may do there, as of now: "invoices:issue". */
  permissions: z.array(z.string()),
  /** ISO 8601. The gateway may keep the answer no longer than this. */
  accessExpiresAt: z.string(),
});
export type Admission = z.infer<typeof admission>;
