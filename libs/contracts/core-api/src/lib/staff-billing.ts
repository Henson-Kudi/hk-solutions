import { z } from 'zod';

/**
 * What HK's staff do to billing and entitlements (ADR 0120, ADR 0124, ADR
 * 0125), reached only through the admin gateway, which drops `/v1` and
 * sends a staff token (ADR 0121).
 *
 * - Under `/staff/tenants/:tenantId/businesses/:businessId/...` the work is
 *   one business's: core enters that business before anything else, so
 *   the change, its Idempotency-Key and both audit entries are saved in
 *   one transaction. Every write takes an Idempotency-Key, which stays the
 *   staff member's own (ADR 0124).
 * - `/staff/price-books`, `/staff/entitlement-policy` and
 *   `/staff/tax-standings/:country` belong to no business: HK's own.
 *
 * Each route needs a permission, which the use case checks again:
 * `platform:entitlements.view` to see claims and the policy,
 * `platform:entitlements.grant` to grant and take back,
 * `platform:entitlements.policy` to change the policy, and
 * `platform:billing.price_books` to publish a book or move a business to it,
 * and `platform:tax.manage` to see and set HK's tax standings (ADR 0127).
 */
export const CORE_STAFF_BILLING_ROUTES = {
  /** GET: every claim of the business, taken back or not, oldest first. */
  claims: '/staff/tenants/:tenantId/businesses/:businessId/claims',
  /** POST: grants a product for a while, with a reason. */
  grants: '/staff/tenants/:tenantId/businesses/:businessId/grants',
  /** DELETE: takes a grant back now. It stays in the history. */
  grant: '/staff/tenants/:tenantId/businesses/:businessId/grants/:claimId',
  /** POST: moves the business to a later price book, from a date. */
  priceMoves: '/staff/tenants/:tenantId/businesses/:businessId/price-moves',
  /** POST: publishes a price book. A published book is never changed. */
  priceBooks: '/staff/price-books',
  /** GET: HK's policy. PUT: changes it, at the version read. */
  policy: '/staff/entitlement-policy',
  /**
   * GET: HK's standings for tax in a country, the earliest first. POST:
   * sets a new one, from now or a later instant (ADR 0127). A standing is
   * never changed: a later one follows it.
   */
  taxStandings: '/staff/tax-standings/:country',
} as const;

/**
 * The limits below only stop a request that is plainly not what a client
 * sends. Core checks each value itself, and its refusal says what is
 * wrong.
 */
const product = z.string().min(1).max(64);
const instant = z.string().min(1).max(64);
const days = z.number().int().min(0).max(3650);
const included = z.record(z.string().min(1).max(64), z.number().int().min(0));

export const staffGrantRequest = z.strictObject({
  product,
  /** Meters the grant adds, as { users: 2 }; {} for none. */
  included,
  reason: z.string().min(1).max(500),
  /** ISO 8601: when the grant ends. */
  endsAt: instant,
});
export type StaffGrantRequest = z.infer<typeof staffGrantRequest>;

export const claimView = z.object({
  id: z.uuid(),
  product: z.string(),
  source: z.enum(['SUBSCRIPTION', 'TRIAL', 'GRANT']),
  included: z.record(z.string(), z.number()),
  /** ISO 8601. */
  startsAt: z.string(),
  endsAt: z.string(),
  /** Why HK granted it; null for a subscription or a trial. */
  reason: z.string().nullable(),
  grantedBy: z.uuid().nullable(),
  revokedAt: z.string().nullable(),
  revokedBy: z.uuid().nullable(),
});
export type ClaimView = z.infer<typeof claimView>;

export const claimList = z.object({ claims: z.array(claimView) });
export type ClaimList = z.infer<typeof claimList>;

export const staffPriceMoveRequest = z.strictObject({
  priceBookId: z.string().min(1).max(100),
  /** ISO 8601: from when the new prices apply. */
  from: instant,
});
export type StaffPriceMoveRequest = z.infer<typeof staffPriceMoveRequest>;

/**
 * A price book as billing reads it (core/billing's `parsePriceBook`). It is
 * passed on whole: core refuses what is not a book, and says why.
 */
export const staffPublishPriceBookRequest = z.record(z.string(), z.unknown());
export type StaffPublishPriceBookRequest = z.infer<
  typeof staffPublishPriceBookRequest
>;

/** The book published, by what names it. */
export const publishedPriceBook = z.object({
  id: z.string(),
  country: z.string(),
  currency: z.string(),
  version: z.number().int(),
  /** Null for the country's public book; a tenant's id for a negotiated one. */
  tenantId: z.uuid().nullable(),
});
export type PublishedPriceBook = z.infer<typeof publishedPriceBook>;

/** HK's policy: version 0 is the default, until staff set one. */
export const entitlementPolicyView = z.object({
  graceDays: z.number().int(),
  readOnlyDays: z.number().int(),
  version: z.number().int(),
});
export type EntitlementPolicyView = z.infer<typeof entitlementPolicyView>;

export const staffSetPolicyRequest = z.strictObject({
  graceDays: days,
  readOnlyDays: days,
  /** The version read: refused with 409 when another change came first. */
  version: z.number().int().min(0),
});
export type StaffSetPolicyRequest = z.infer<typeof staffSetPolicyRequest>;

/** The kinds of HK's standing in a country (ADR 0127). */
export const TAX_STANDING_KIND_VALUES = [
  'registered',
  'by_customer',
  'reverse_charge',
  'not_liable',
] as const;

export const staffSetTaxStandingRequest = z.strictObject({
  kind: z.enum(TAX_STANDING_KIND_VALUES),
  /** HK's tax number there: for `registered` and `by_customer` only. */
  taxNumber: z.string().min(1).max(64).optional(),
  /** ISO 8601: from when. Now when absent; never in the past. */
  from: instant.optional(),
});
export type StaffSetTaxStandingRequest = z.infer<
  typeof staffSetTaxStandingRequest
>;

export const taxStandingView = z.object({
  id: z.uuid(),
  country: z.string(),
  kind: z.enum(TAX_STANDING_KIND_VALUES),
  taxNumber: z.string().nullable(),
  from: z.string(),
  setBy: z.uuid(),
  setAt: z.string(),
});
export type TaxStandingView = z.infer<typeof taxStandingView>;

export const taxStandingList = z.object({
  standings: z.array(taxStandingView),
});
export type TaxStandingList = z.infer<typeof taxStandingList>;
