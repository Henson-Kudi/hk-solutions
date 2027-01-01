import { z } from 'zod';

/**
 * HK's staff review of ID numbers held by businesses of more than one
 * account (ADR 0141), reached only through the admin gateway, which drops
 * `/v1` and sends a staff token (ADR 0121). It needs
 * `platform:registrations.review`, which the use case checks again.
 *
 * Numbers are never unique across merchants (ADR 0139): a line here is a
 * thing to look at, never a refusal. It names the field and the businesses,
 * never the number.
 */
export const CORE_STAFF_REGISTRATION_ROUTES = {
  /** GET: every ID number held in two accounts or more. */
  shared: '/staff/shared-registrations',
} as const;

export const sharedRegistrationHolder = z.object({
  tenantId: z.uuid(),
  businessId: z.uuid(),
  /** The name it trades under; null when the business is gone. */
  name: z.string().nullable(),
});

export const sharedRegistrationLine = z.object({
  /** ISO 3166-1 alpha-2: "CM". */
  country: z.string(),
  /** The pack field's key: "niu". Never its value. */
  field: z.string(),
  /** Of two accounts or more, by account then business. */
  businesses: z.array(sharedRegistrationHolder).min(2),
});
export type SharedRegistrationLine = z.infer<typeof sharedRegistrationLine>;

export const sharedRegistrationList = z.object({
  shared: z.array(sharedRegistrationLine),
});
export type SharedRegistrationList = z.infer<typeof sharedRegistrationList>;
