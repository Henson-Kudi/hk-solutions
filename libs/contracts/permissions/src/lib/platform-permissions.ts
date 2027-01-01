/**
 * What HK's own staff may do on the platform (ADR 0120). Kept apart from a
 * business's permissions: a staff role holds only these, and a business's
 * role never holds one.
 *
 * Each is written "platform:<area>.<action>". One no use case checks yet is
 * still named, so a role can be made ready for it.
 */
export const PLATFORM_PERMISSIONS = [
  /** See the staff, their roles and the invitations. */
  'platform:staff.view',
  /** Invite staff, make and change roles, suspend and remove staff. */
  'platform:staff.manage',
  /** See tenants, businesses and their subscriptions. */
  'platform:tenants.view',
  /** See what each business may use, and why (ADR 0045). */
  'platform:entitlements.view',
  /** Give a business a product, or take a grant back (ADR 0045). */
  'platform:entitlements.grant',
  /** Set the grace and the read-only days (ADR 0045). */
  'platform:entitlements.policy',
  /** Publish price books, and move customers to new prices (ADR 0049). */
  'platform:billing.price_books',
  /** Set HK's own VAT standing in each country (ADR 0120). */
  'platform:tax.manage',
  /**
   * See which businesses of different accounts hold the same ID number,
   * for fraud review (ADR 0141). Never the number itself.
   */
  'platform:registrations.review',
] as const;

export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const isPlatformPermission = (
  value: unknown,
): value is PlatformPermission =>
  typeof value === 'string' &&
  (PLATFORM_PERMISSIONS as readonly string[]).includes(value);
